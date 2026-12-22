/** Sentry issues shown in Duet (not Duet's own error monitoring, which is #lib/sentry). */

export interface SentryIssue {
	id: string;
	/** Sentry's readable id, like "WEB-1A". */
	shortId: string;
	title: string;
	/** Where it happened, e.g. a function or route. */
	culprit: string | null;
	level: string;
	/** The issue's page in Sentry. */
	url: string | null;
	events: number;
	users: number;
	firstSeen: string | null;
	lastSeen: string | null;
	project: { id: string; slug: string };
}

/** The open task made from an issue. `slug` is null when the viewer can't see its project. */
export interface SentryIssueTask {
	id: string;
	title: string;
	projectId: string;
	slug: string | null;
	projectName: string;
}

export interface SentryProjectLink {
	id: string;
	orgSlug: string;
	projectSlug: string;
	/** False once the connection behind it is gone, or its owner no longer owns the project. */
	available: boolean;
}

export interface SentryConnectionSummary {
	id: string;
	orgSlug: string;
	kind: 'integration' | 'personal';
	/** Whether tasks also appear on the Sentry issue. */
	linksBack: boolean;
	/** Where to find an integration's installation id, which makes that possible. */
	installationsUrl: string;
	/** How many Duet projects' links use it. */
	linkCount: number;
}

/** The most issues fetched, and counted, per organisation. */
export const SENTRY_ISSUE_LIMIT = 100;

/**
 * The organisation and issue in a Sentry issue URL, or null if it isn't one. `issue` is the
 * numeric id or a short id. `host` is where Sentry lives; organisations have subdomains of it.
 */
export function parseSentryIssueUrl(
	raw: string,
	host: string
): { org: string; issue: string } | null {
	const text = raw.trim();
	if (!/^https?:\/\/\S+$/i.test(text)) return null;
	let url: URL;
	try {
		url = new URL(text);
	} catch {
		return null;
	}
	const subdomain =
		url.host === host ? null : url.host.endsWith(`.${host}`) ? url.host.slice(0, -host.length - 1) : undefined;
	if (subdomain === undefined) return null;
	const path = url.pathname.split('/').filter(Boolean);
	const at = path.indexOf('issues');
	const issue = path[at + 1];
	if (at < 0 || !issue || !/^(\d+|[a-z0-9_-]+-[a-z0-9]+)$/i.test(issue)) return null;
	// /organizations/<org>/issues/<id>, <org>.sentry.io/issues/<id>, or the older /<org>/<project>/issues/<id>.
	const org = path[0] === 'organizations' ? path[1] : (subdomain ?? (at > 0 ? path[0] : null));
	return org && isOrgSlug(org) ? { org: org.toLowerCase(), issue } : null;
}

export function isOrgSlug(text: string): boolean {
	return /^[a-z0-9][a-z0-9_-]{0,99}$/i.test(text);
}
