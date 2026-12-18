import * as Sentry from '@sentry/sveltekit';
import { deflateSync, inflateSync } from 'node:zlib';
import type { Handle } from '@sveltejs/kit/hooks';
import { scrub, scrubDeep } from '#lib/sentry';

/**
 * Session replay recordings start each segment with a "meta" entry holding the page's full URL,
 * and the browser SDK has no hook for it. On a project page that URL has the project's name (in
 * its slug) and the open task's id, so recordings are scrubbed here, on their way through Duet's
 * tunnel, before they're forwarded to Sentry.
 */

const enc = new TextEncoder();
const dec = new TextDecoder();

/** rrweb entry types that carry URLs: meta (the page) and custom (navigation and request breadcrumbs). */
const META = 4;
const CUSTOM = 5;

/** A recording item is `{"segment_id":…}\n` followed by the entries, as JSON or zlib-compressed JSON. */
function scrubRecording(payload: Uint8Array): Uint8Array {
	const newline = payload.indexOf(0x0a);
	if (newline < 0) return payload;
	const header = payload.subarray(0, newline + 1);
	const body = payload.subarray(newline + 1);
	let compressed = true;
	let json: string;
	try {
		json = dec.decode(inflateSync(body));
	} catch {
		compressed = false;
		json = dec.decode(body);
	}
	const entries = JSON.parse(json) as { type: number; data: unknown }[];
	const scrubbed = entries.map((entry) =>
		entry.type === META || entry.type === CUSTOM ? { ...entry, data: scrubDeep(entry.data) } : entry
	);
	const out = enc.encode(JSON.stringify(scrubbed));
	return concat([header, compressed ? deflateSync(out) : out]);
}

function concat(parts: Uint8Array[]): Uint8Array {
	const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
	let at = 0;
	for (const p of parts) {
		out.set(p, at);
		at += p.length;
	}
	return out;
}

/**
 * Rebuilds an envelope (header line, then item header + payload pairs) with every replay
 * recording scrubbed. Items with a `length` are read by length, the rest up to the next newline.
 * Anything it can't parse is passed on unchanged.
 */
export function scrubEnvelope(envelope: Uint8Array): Uint8Array {
	try {
		let at = envelope.indexOf(0x0a);
		if (at < 0) return envelope;
		const parts: Uint8Array[] = [envelope.subarray(0, at + 1)];
		at++;
		while (at < envelope.length) {
			const headerEnd = envelope.indexOf(0x0a, at);
			if (headerEnd < 0) break;
			const header = JSON.parse(dec.decode(envelope.subarray(at, headerEnd))) as {
				type?: string;
				length?: number;
			};
			at = headerEnd + 1;
			let payload: Uint8Array;
			if (typeof header.length === 'number') {
				payload = envelope.subarray(at, at + header.length);
				at += header.length;
				if (envelope[at] === 0x0a) at++;
			} else {
				const end = envelope.indexOf(0x0a, at);
				payload = envelope.subarray(at, end < 0 ? envelope.length : end);
				at = end < 0 ? envelope.length : end + 1;
			}
			if (header.type === 'replay_recording') payload = scrubRecording(payload);
			else if (header.type === 'replay_event') {
				const event = JSON.parse(dec.decode(payload)) as { urls?: string[] };
				if (event.urls) event.urls = event.urls.map((url) => scrub(url));
				payload = enc.encode(JSON.stringify(event));
			}
			parts.push(enc.encode(JSON.stringify({ ...header, length: payload.length }) + '\n'));
			parts.push(payload, enc.encode('\n'));
		}
		return concat(parts);
	} catch {
		return envelope;
	}
}

/**
 * Serves the browser SDK's tunnel (hooks.client.ts sets `tunnel: true`), scrubbing replay
 * recordings first. It runs before `sentryHandle`, and instrumentation.server.ts turns off the
 * SDK's own interception, so no tunnel request reaches Sentry without passing through here.
 */
export const sentryTunnelHandle: Handle = async ({ event, resolve }) => {
	if (!Sentry.isTunnelRequest(event.request)) return resolve(event);
	const body = scrubEnvelope(new Uint8Array(await event.request.arrayBuffer()));
	// The body's length may have changed; the forwarder needs it to be right.
	const headers = new Headers(event.request.headers);
	headers.set('content-length', String(body.length));
	const request = new Request(event.request.url, { method: 'POST', headers, body: body as Uint8Array<ArrayBuffer> });
	return Sentry.handleTunnelRequestIfMatched(request) ?? new Response(null, { status: 404 });
};
