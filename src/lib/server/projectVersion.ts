import { createHash } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

const MAX_URL_LEN = 500;
const TIMEOUT_MS = 5000;
const MAX_BYTES = 256 * 1024;
const MAX_REDIRECTS = 3;
const MAX_VERSION_LEN = 40;
const CACHE_MS = 60_000;

/** A failure whose message is safe and useful to show on the project. */
class VersionError extends Error {}

/**
 * Validate a version URL typed into the project form: '' clears it (null), an http(s)
 * URL is kept, anything else is an error message.
 */
export function parseVersionUrl(raw: string): { url: string | null } | { error: string } {
	const text = raw.trim();
	if (!text) return { url: null };
	if (text.length > MAX_URL_LEN) return { error: 'The version URL is too long' };
	let url: URL;
	try {
		url = new URL(text);
	} catch {
		return { error: 'The version URL isn’t a valid URL' };
	}
	if (url.protocol !== 'http:' && url.protocol !== 'https:')
		return { error: 'The version URL must start with http:// or https://' };
	return { url: url.href };
}

// Addresses a project's version URL must not reach in production, so the server can't
// be used to probe its own network.
const blocked = new BlockList();
for (const [net, prefix] of [
	['0.0.0.0', 8],
	['10.0.0.0', 8],
	['100.64.0.0', 10],
	['127.0.0.0', 8],
	['169.254.0.0', 16],
	['172.16.0.0', 12],
	['192.168.0.0', 16],
	['224.0.0.0', 4],
	['240.0.0.0', 4]
] as const)
	blocked.addSubnet(net, prefix, 'ipv4');
for (const [net, prefix] of [
	['::', 128],
	['::1', 128],
	['fc00::', 7],
	['fe80::', 10],
	['ff00::', 8]
] as const)
	blocked.addSubnet(net, prefix, 'ipv6');

function isBlockedAddress(address: string): boolean {
	const v4Mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
	if (v4Mapped) return blocked.check(v4Mapped[1], 'ipv4');
	return blocked.check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4');
}

/** In development, local addresses are allowed so a project can point at a dev server. */
const allowPrivate = process.env.NODE_ENV !== 'production';

async function assertPublicHost(url: URL): Promise<void> {
	if (allowPrivate) return;
	const host = url.hostname.replace(/^\[|\]$/g, '');
	const addresses = isIP(host) ? [{ address: host }] : await lookup(host, { all: true });
	if (!addresses.length || addresses.some((a) => isBlockedAddress(a.address)))
		throw new VersionError('That address isn’t reachable from Duet');
}

async function readCapped(res: Response): Promise<string> {
	if (!res.body) return '';
	const reader = res.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		total += value.byteLength;
		if (total > MAX_BYTES) {
			await reader.cancel();
			throw new VersionError('The response is too large');
		}
		chunks.push(value);
	}
	return new TextDecoder().decode(Buffer.concat(chunks));
}

async function fetchVersion(href: string, token: string | null): Promise<string> {
	let url = new URL(href);
	// The token only goes to the version URL's own origin, never to a redirect elsewhere.
	const tokenOrigin = url.origin;
	const signal = AbortSignal.timeout(TIMEOUT_MS);
	for (let hop = 0; ; hop++) {
		await assertPublicHost(url);
		const headers: Record<string, string> = { accept: 'application/json' };
		if (token && url.origin === tokenOrigin) headers.authorization = `Bearer ${token}`;
		const res = await fetch(url, { redirect: 'manual', signal, headers });
		const location = res.headers.get('location');
		if (res.status >= 300 && res.status < 400 && location) {
			if (hop >= MAX_REDIRECTS) throw new VersionError('Too many redirects');
			url = new URL(location, url);
			if (url.protocol !== 'http:' && url.protocol !== 'https:')
				throw new VersionError('Redirected to a non-http URL');
			continue;
		}
		// An error status can still carry the version (a monitor endpoint answers 503 while the
		// app is down), so read the body either way and only report the status if it has none.
		const httpError = res.ok ? null : `The URL returned HTTP ${res.status}`;
		let body: unknown;
		try {
			body = JSON.parse(await readCapped(res));
		} catch (e) {
			if (httpError) throw new VersionError(httpError);
			throw e instanceof VersionError ? e : new VersionError('The response isn’t JSON');
		}
		const version =
			body && typeof body === 'object' ? (body as Record<string, unknown>).version : undefined;
		if (typeof version !== 'string' && typeof version !== 'number')
			throw new VersionError(
				httpError ??
					(token
						? 'The JSON has no "version" field'
						: 'The JSON has no "version" field (if it needs a token, add a MONITOR_TOKEN secret)')
			);
		const text = String(version).trim().slice(0, MAX_VERSION_LEN);
		if (!text) throw new VersionError('The "version" field is empty');
		return text;
	}
}

export type VersionResult = { version: string } | { error: string };

// Short cache per URL and token so every page view doesn't hit the project's server. The
// token is part of the key (hashed) so adding or changing it takes effect at once.
const cache = new Map<string, { at: number; result: VersionResult }>();

/**
 * The `version` from a project's version URL, or why it couldn't be read. `token` is sent
 * as `Authorization: Bearer <token>`, as `@devotion/monitor` endpoints expect.
 */
export async function getProjectVersion(
	url: string,
	token: string | null = null
): Promise<VersionResult> {
	const key = token ? `${url}\n${createHash('sha256').update(token).digest('hex')}` : url;
	const hit = cache.get(key);
	if (hit && Date.now() - hit.at < CACHE_MS) return hit.result;
	let result: VersionResult;
	try {
		result = { version: await fetchVersion(url, token) };
	} catch (e) {
		result = {
			error:
				e instanceof VersionError
					? e.message
					: e instanceof Error && e.name === 'TimeoutError'
						? 'The URL took too long to respond'
						: 'The URL couldn’t be reached'
		};
	}
	if (cache.size > 500) cache.clear();
	cache.set(key, { at: Date.now(), result });
	return result;
}
