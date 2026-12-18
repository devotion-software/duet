/**
 * Starts Sentry on the server. SvelteKit runs this before any app code, so the SDK can hook into
 * Node's http module and SvelteKit's own tracing. Off unless SENTRY_DSN is set. What it may send
 * is limited by #lib/sentry.
 */
import 'dotenv/config';
import * as Sentry from '@sentry/sveltekit';
import { sentryEnvironment, sharedOptions, tracesSampleRate } from '#lib/sentry';

const dsn = process.env.SENTRY_DSN?.trim();
if (dsn) {
	const rate = tracesSampleRate(process.env.SENTRY_TRACES_SAMPLE_RATE);
	Sentry.init({
		dsn,
		environment: sentryEnvironment(
			process.env.SENTRY_ENVIRONMENT,
			process.env.NODE_ENV === 'production'
		),
		serverName: 'duet',
		// The monitor polls /health every minute; tracing it would only use up the quota.
		tracesSampler: ({ name }) => (/\/health$/.test(name) ? 0 : rate),
		// Browser events come in through Duet's own origin (hooks.client.ts), so ad blockers don't
		// drop them. Duet serves the tunnel itself (sentryTunnelHandle in hooks.server.ts) to scrub
		// replay recordings, so the SDK mustn't answer those requests before the app sees them.
		integrations: [Sentry.serveTunnelIntegration({ intercept: false })],
		...sharedOptions()
	});
}
