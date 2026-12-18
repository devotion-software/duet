import { APIError } from 'better-auth';
import { error } from '@sveltejs/kit';
import { auth } from '#lib/auth';
import { APP_STYLES, type AppStyle } from '#lib/types';
import { runWithRequestContext } from '#lib/server/request-context';
import * as Sentry from '@sentry/sveltekit';
import { sentryTunnelHandle } from '#lib/server/sentryTunnel';
import { sequence } from '@sveltejs/kit/hooks';
import type { Handle, HandleServerError } from '@sveltejs/kit/hooks';

/** Auth and the app-wide style. `handle` below wraps it in Sentry's. */
const appHandle: Handle = async ({ event, resolve }) => {
	// The status endpoint must answer even when auth or the database is failing, and
	// monitors send no session, so skip the session lookup entirely.
	if (event.url.pathname === '/health') {
		event.locals.user = null;
		event.locals.session = null;
		event.locals.isAiAgent = false;
		return resolve(event);
	}

	// Populate locals for every request so load functions & actions can gate access.
	// Better Auth's own endpoints are served by src/routes/api/auth/[...all].
	// When an `x-api-key` header is present, the api-key plugin verifies it here
	// (enableSessionForAPIKeys) and can throw — e.g. once the key's rate limit is
	// exceeded. Left uncaught, that crashes every single request through this hook
	// with an opaque 500, hiding the real 429/rate-limit response the caller needs
	// to see (and back off on).
	let session;
	try {
		session = await auth.api.getSession({ headers: event.request.headers });
	} catch (err) {
		if (err instanceof APIError) error(err.statusCode ?? 500, err.message);
		throw err;
	}
	event.locals.user = session?.user ?? null;
	event.locals.session = session?.session ?? null;
	// The api-key plugin mocks a session when it finds a valid `x-api-key` header
	// (enableSessionForAPIKeys); that header only ever comes from a scripted/MCP
	// client, never the browser, so its presence plus a resolved session is how we
	// tell an AI-agent request apart from a real signed-in user.
	event.locals.isAiAgent = Boolean(event.request.headers.get('x-api-key') && session);
	// Just the id: #lib/sentry drops anything else about the user.
	if (event.locals.user) Sentry.setUser({ id: event.locals.user.id });

	// Apply the user's app-wide style on <html> during SSR so it's right before first
	// paint (no flash) and consistent across devices. Validated so an unexpected stored
	// value can't be injected into the markup.
	const raw = event.locals.user?.appStyle;
	const style: AppStyle = APP_STYLES.includes(raw as AppStyle) ? (raw as AppStyle) : 'soft';
	return runWithRequestContext({ isAiAgent: event.locals.isAiAgent }, () =>
		resolve(event, {
			transformPageChunk: ({ html }) => html.replace('data-style="soft"', `data-style="${style}"`)
		})
	);
};

/**
 * The browser SDK's tunnel first, so replay recordings are scrubbed before they're forwarded
 * (#lib/server/sentryTunnel). Then Sentry traces the request, and the app handles it. Without
 * SENTRY_DSN both Sentry steps just pass the request on.
 */
export const handle: Handle = sequence(sentryTunnelHandle, Sentry.sentryHandle(), appHandle);

/**
 * Errors thrown by our code or something it calls go to Sentry (when SENTRY_DSN is set) and the
 * console. Expected ones like `error(404, …)` and SvelteKit's own 404s aren't bugs, so they don't.
 */
export const handleError: HandleServerError = Sentry.handleErrorWithSentry<HandleServerError>(
	({ kind, error, event }) => {
		if (kind !== 'unknown') return;
		console.error(`[request] ${event.request.method} ${event.route.id ?? '(no route)'}`, error);
	}
);
