/**
 * Sentry settings shared by the server (src/instrumentation.server.ts) and the browser
 * (src/hooks.client.ts).
 *
 * Privacy: task titles, descriptions and project names are private, so none of them may reach
 * Sentry. Project URLs carry the project's name in their slug (`/app/website-redesign-x1y2z`),
 * ids and invite tokens are 22 and 40 characters, and `?task=` names the open task. So every
 * URL-ish string in an event has its query string dropped, project slugs replaced with
 * `:project` and id-or-token-sized segments with `:id`. No cookies, headers, IPs, names or
 * emails are sent: only a user id. Session replays mask all text, inputs and attributes that
 * could hold user content, and block images and video.
 */
import type { Breadcrumb, ErrorEvent, Event } from '@sentry/sveltekit';

/** The release the Vite plugin uploads source maps under (vite.config.ts). */
export const SENTRY_RELEASE = `duet@${__APP_VERSION__}`;

/** Ids are 22 characters and invite tokens 40 (server/ids.ts); real words in our paths are far shorter. */
const SECRET = /[A-Za-z0-9_-]{20,}/g;
/** A query string or fragment inside a URL or path, up to whitespace or a quote. */
const QUERY = /[?#][^\s"'`]*/g;
/** A project page: its slug is made from the project's name. Other /app pages keep their path. */
const PROJECT = /\/app\/(?!(?:settings|urgency|sentry)\b)[a-z0-9-]+/g;

/** "/app/website-redesign-x1y2z?task=AbC…" → "/app/:project" */
export function scrub(text: string): string;
export function scrub(text: string | undefined): string | undefined;
export function scrub(text: string | undefined): string | undefined {
	if (!text) return text;
	return text.replace(QUERY, '').replace(PROJECT, '/app/:project').replace(SECRET, ':id');
}

/** Only the slugs, ids and tokens, for text where "?" isn't a query string. */
export const scrubIds = (text: string) =>
	text.replace(PROJECT, '/app/:project').replace(SECRET, ':id');

/** Scrubs string values one level deep (span and breadcrumb data are flat). */
function scrubValues<T extends Record<string, unknown> | undefined>(data: T): T {
	if (!data) return data;
	const out: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(data)) out[k] = typeof v === 'string' ? scrub(v) : v;
	return out as T;
}

/** Scrubs every string in a value, however deep (replay recording payloads are nested). */
export function scrubDeep<T>(value: T): T {
	if (typeof value === 'string') return scrub(value) as T;
	if (Array.isArray(value)) return value.map(scrubDeep) as T;
	if (value && typeof value === 'object') {
		const out: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(value)) out[k] = scrubDeep(v);
		return out as T;
	}
	return value;
}

/**
 * Span attributes the SDK adds even with sendDefaultPii off: the visitor's IP, the raw query string
 * (no "?", so scrub() can't spot it) and every request header, cookies included.
 */
const DROPPED_ATTRIBUTE =
	/^(user\.(ip_address|email|name|username)|client\.address|url\.query|http\.query|http\.(request|response)\.header\.)/;
/** Prose and SQL, where "?" is a question or a placeholder rather than a query string. */
const PROSE_ATTRIBUTE = /^(db\.query\.|sveltekit\.load\.result\.message$|sentry\.status\.message$)/;

/** Span attributes are plain values, or `{ value, type }` once typed. */
function scrubAttributes(attrs: Record<string, unknown>): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(attrs)) {
		if (DROPPED_ATTRIBUTE.test(k)) continue;
		const clean = PROSE_ATTRIBUTE.test(k) ? scrubIds : scrub;
		if (typeof v === 'string') out[k] = clean(v);
		else if (v && typeof v === 'object' && 'value' in v && typeof v.value === 'string')
			out[k] = { ...v, value: clean(v.value) };
		else out[k] = v;
	}
	return out;
}

/**
 * Spans are streamed to Sentry one by one (the SDK's default), so they skip beforeSend: their name
 * and attributes (url.full, url.path, http.target…) are scrubbed here.
 */
export function scrubSpan<T extends { name: string; attributes: Record<string, unknown> }>(span: T): T {
	return { ...span, name: scrub(span.name), attributes: scrubAttributes(span.attributes) };
}

export function scrubBreadcrumb(crumb: Breadcrumb): Breadcrumb {
	// Console breadcrumbs carry the raw logged values, which could be anything; keep the message only.
	if (crumb.category === 'console') return { ...crumb, message: scrub(crumb.message), data: undefined };
	return { ...crumb, message: scrub(crumb.message), data: scrubValues(crumb.data) };
}

/** Strips anything that could hold private content or personal details from an error or transaction. */
export function scrubEvent<T extends Event>(event: T): T {
	if (event.request) {
		const ua = event.request.headers?.['user-agent'] ?? event.request.headers?.['User-Agent'];
		event.request = {
			method: event.request.method,
			url: scrub(event.request.url),
			...(ua ? { headers: { 'user-agent': ua } } : {})
		};
	}
	if (event.user) event.user = event.user.id ? { id: event.user.id } : undefined;
	event.transaction = scrub(event.transaction);
	// Replay events list the pages the session visited.
	const urls = (event as { urls?: string[] }).urls;
	if (urls) (event as { urls?: string[] }).urls = urls.map((url) => scrub(url));
	if (event.breadcrumbs) event.breadcrumbs = event.breadcrumbs.map(scrubBreadcrumb);
	if (event.spans) {
		for (const span of event.spans) {
			span.description = scrub(span.description);
			span.data = scrubValues(span.data);
		}
	}
	const trace = event.contexts?.trace;
	if (trace?.data) trace.data = scrubValues(trace.data);
	for (const ex of event.exception?.values ?? []) if (ex.value) ex.value = scrubIds(ex.value);
	return event;
}

/** 0–1, defaulting to 10% of requests / page loads traced. */
export function tracesSampleRate(value: string | undefined): number {
	const n = Number(value);
	return value && Number.isFinite(n) && n >= 0 && n <= 1 ? n : 0.1;
}

/** SENTRY_ENVIRONMENT if set, otherwise production or development. */
export function sentryEnvironment(configured: string | undefined, production: boolean): string {
	return configured?.trim() || (production ? 'production' : 'development');
}

/** Options common to both SDKs. */
export function sharedOptions() {
	return {
		release: SENTRY_RELEASE,
		sendDefaultPii: false,
		beforeSend: (event: ErrorEvent) => scrubEvent(event),
		beforeSendSpan: scrubSpan,
		beforeBreadcrumb: (crumb: Breadcrumb) => scrubBreadcrumb(crumb)
	};
}
