import { SENTRY_ISSUE_LIMIT, type SentryIssue } from '#lib/sentryIssues';

/**
 * A small client for the parts of Sentry's API Duet uses. sentry.io forwards each request to
 * the region the organisation lives in, so one base URL covers the US and EU.
 */

const TIMEOUT_MS = 10_000;
/** Sentry looks back 90 days when no period is given. Sent explicitly so the count can't quietly shrink. */
const PERIOD = '90d';
const MAX_PROJECT_PAGES = 10;

function baseUrl(): URL {
	return new URL(process.env.SENTRY_API_BASE_URL || 'https://sentry.io');
}

/** The host Sentry's pages are on, for recognising issue links. */
export function sentryHost(): string {
	return baseUrl().host;
}

/** A failure whose message is safe and useful to show. */
export class SentryError extends Error {
	constructor(
		message: string,
		readonly status?: number
	) {
		super(message);
	}
}

async function request(
	token: string,
	path: string,
	init: { method?: string; body?: unknown } = {}
): Promise<{ data: unknown; next: string | null }> {
	let res: Response;
	let data: unknown;
	try {
		res = await fetch(new URL(`/api/0/${path}`, baseUrl()), {
			method: init.method ?? 'GET',
			// Never follow a redirect, so the token only ever goes to Sentry.
			redirect: 'error',
			signal: AbortSignal.timeout(TIMEOUT_MS),
			headers: {
				accept: 'application/json',
				authorization: `Bearer ${token}`,
				...(init.body ? { 'content-type': 'application/json' } : {})
			},
			body: init.body ? JSON.stringify(init.body) : undefined
		});
		data = await res.json().catch(() => null);
	} catch (e) {
		throw new SentryError(
			e instanceof Error && e.name === 'TimeoutError'
				? 'Sentry took too long to respond'
				: 'Sentry couldn’t be reached'
		);
	}
	if (!res.ok) throw new SentryError(describe(res.status, data), res.status);
	const next = /<[^>]*>;[^,]*rel="next";[^,]*results="true";[^,]*cursor="([^"]+)"/.exec(
		res.headers.get('link') ?? ''
	);
	return { data, next: next?.[1] ?? null };
}

function describe(status: number, data: unknown): string {
	if (status === 401) return 'Sentry rejected the token. It may have been revoked or expired';
	if (status === 403) {
		const detail = (data as { detail?: unknown } | null)?.detail;
		return `Sentry refused access${typeof detail === 'string' ? `: ${detail.slice(0, 200)}` : ''}`;
	}
	if (status === 404) return 'Sentry couldn’t find that, or the token can’t see it';
	if (status === 429) return 'Sentry is limiting requests. Try again in a minute';
	return `Sentry returned an error (HTTP ${status})`;
}

const org = (slug: string) => `organizations/${encodeURIComponent(slug)}`;
const list = (data: unknown) => (Array.isArray(data) ? (data as Record<string, unknown>[]) : []);

export interface TokenInfo {
	kind: 'integration' | 'personal';
	/** Whether it can add things to issues. */
	canWrite: boolean;
}

/** Checks a token can do what Duet needs in the organisation, and works out what kind it is. */
export async function inspectToken(orgSlug: string, token: string): Promise<TokenInfo> {
	if (token.startsWith('sntrys_'))
		throw new SentryError(
			'That’s an organisation token, which can’t read issues. Use an internal integration or personal token'
		);
	const index = (await request(token, '')).data as {
		auth?: { scopes?: string[] } | null;
		user?: { email?: string } | null;
	} | null;
	const scopes = new Set(index?.auth?.scopes ?? []);
	const can = (resource: string, levels = ['read', 'write', 'admin']) =>
		levels.some((level) => scopes.has(`${resource}:${level}`));
	const missing = ['org', 'project', 'event'].filter((r) => !can(r)).map((r) => `${r}:read`);
	if (missing.length) throw new SentryError(`The token is missing ${missing.join(', ')}`);

	// Listing issues is what an organisation can block for personal tokens, so try it now.
	try {
		await request(token, `${org(orgSlug)}/issues/?limit=1&statsPeriod=${PERIOD}`);
	} catch (e) {
		if (e instanceof SentryError && e.status === 404)
			throw new SentryError(`The token can’t see a Sentry organisation called “${orgSlug}”`, 404);
		throw e;
	}

	// An integration acts as its own user, with an address at this domain.
	const isIntegration = !!index?.user?.email?.endsWith('@proxy-user.sentry.io');
	return { kind: isIntegration ? 'integration' : 'personal', canWrite: can('event', ['write', 'admin']) };
}

/**
 * Where a signed-in member can see the organisation's installation ids. An integration's own
 * token can't list them: Sentry answers 404, because its user isn't a member.
 */
export function installationsUrl(orgSlug: string): string {
	return new URL(`/api/0/${org(orgSlug)}/sentry-app-installations/`, baseUrl()).href;
}

/** Whether the installation is this integration's own, in this organisation. */
export async function ownsInstallation(orgSlug: string, token: string, installationId: string): Promise<boolean> {
	try {
		const { data } = await request(token, `sentry-app-installations/${encodeURIComponent(installationId)}/`);
		return (data as { organization?: { slug?: string } } | null)?.organization?.slug === orgSlug;
	} catch (e) {
		if (e instanceof SentryError && (e.status === 403 || e.status === 404)) return false;
		throw e;
	}
}

export interface SentryProject {
	id: string;
	slug: string;
	name: string;
}

export async function listProjects(orgSlug: string, token: string): Promise<SentryProject[]> {
	const found: SentryProject[] = [];
	let cursor: string | null = null;
	for (let page = 0; page < MAX_PROJECT_PAGES; page++) {
		const params = new URLSearchParams({ per_page: '100', collapse: 'latestDeploys' });
		if (cursor) params.set('cursor', cursor);
		const { data, next } = await request(token, `${org(orgSlug)}/projects/?${params}`);
		for (const p of list(data))
			found.push({ id: String(p.id), slug: String(p.slug), name: String(p.name ?? p.slug) });
		cursor = next;
		if (!cursor) break;
	}
	return found;
}

function httpUrl(value: unknown): string | null {
	return typeof value === 'string' && /^https?:\/\//i.test(value) ? value : null;
}

function toIssue(raw: Record<string, unknown>): SentryIssue {
	const project = (raw.project ?? {}) as { id?: unknown; slug?: unknown };
	return {
		id: String(raw.id),
		shortId: String(raw.shortId ?? raw.id),
		title: String(raw.title || 'Untitled issue'),
		culprit: raw.culprit ? String(raw.culprit) : null,
		level: String(raw.level ?? 'error'),
		url: httpUrl(raw.permalink),
		events: Number(raw.count) || 0,
		users: Number(raw.userCount) || 0,
		firstSeen: raw.firstSeen ? String(raw.firstSeen) : null,
		lastSeen: raw.lastSeen ? String(raw.lastSeen) : null,
		project: { id: String(project.id ?? ''), slug: String(project.slug ?? '') }
	};
}

/** Unresolved issues in these projects, most recently seen first; `more` if they don't all fit. */
export async function listUnresolvedIssues(
	orgSlug: string,
	token: string,
	projectIds: string[]
): Promise<{ issues: SentryIssue[]; more: boolean }> {
	const params = new URLSearchParams({
		query: 'is:unresolved',
		statsPeriod: PERIOD,
		// No event timeline: it isn't shown.
		groupStatsPeriod: '',
		sort: 'date',
		limit: String(SENTRY_ISSUE_LIMIT)
	});
	for (const id of projectIds) params.append('project', id);
	const { data, next } = await request(token, `${org(orgSlug)}/issues/?${params}`);
	return { issues: list(data).map(toIssue), more: !!next };
}

/** One issue, by numeric or short id. */
export async function getIssue(orgSlug: string, token: string, issue: string): Promise<SentryIssue> {
	let id = issue;
	if (!/^\d+$/.test(issue)) {
		const { data } = await request(token, `${org(orgSlug)}/shortids/${encodeURIComponent(issue)}/`);
		id = String((data as { groupId?: unknown } | null)?.groupId ?? '');
		if (!/^\d+$/.test(id)) throw new SentryError('Sentry couldn’t find that issue', 404);
	}
	const { data } = await request(token, `${org(orgSlug)}/issues/${id}/`);
	return toIssue((data ?? {}) as Record<string, unknown>);
}

/** Show a task on the Sentry issue, under the integration's name. */
export async function linkIssueToTask(
	token: string,
	installationId: string,
	issueId: string,
	task: { url: string; projectName: string; id: string }
): Promise<void> {
	await request(token, `sentry-app-installations/${encodeURIComponent(installationId)}/external-issues/`, {
		method: 'POST',
		body: {
			issueId: Number(issueId),
			webUrl: task.url,
			project: task.projectName,
			identifier: task.id
		}
	});
}
