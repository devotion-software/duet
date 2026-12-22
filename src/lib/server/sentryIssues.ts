import { error } from '@sveltejs/kit';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { db } from './db';
import {
	projectMembers,
	projects,
	sentryConnections,
	sentryIssueTasks,
	sentryProjectLinks,
	todos,
	type Role
} from './db/app.schema';
import { canEdit } from './authz';
import { decrypt, encrypt } from './encryption';
import { newId } from './ids';
import {
	getIssue,
	inspectToken,
	installationsUrl,
	linkIssueToTask,
	listProjects,
	listUnresolvedIssues,
	ownsInstallation,
	SentryError,
	sentryHost
} from './sentryApi';
import { addUrlLink, createTodo } from './todos';
import {
	parseSentryIssueUrl,
	type SentryConnectionSummary,
	type SentryIssue,
	type SentryIssueTask,
	type SentryProjectLink
} from '#lib/sentryIssues';

/** Runs `work`, turning a Sentry failure into a 400 whose message the app can show. */
export async function orBadRequest<T>(work: Promise<T>): Promise<T> {
	try {
		return await work;
	} catch (e) {
		if (e instanceof SentryError) error(400, e.message);
		throw e;
	}
}

type Connection = typeof sentryConnections.$inferSelect;

// ─── Connections ────────────────────────────────────────────────────────────
// Tokens are bound to the user + connection ids; see server/encryption.ts.
const context = (userId: string, id: string) => `${userId}:${id}`;
const sealToken = (token: string, userId: string, id: string) =>
	encrypt(token, 'sentry-connections:v1', context(userId, id));

function tokenOf(c: Connection): string {
	try {
		return decrypt(c.token, 'sentry-connections:v1', context(c.userId, c.id));
	} catch {
		throw new SentryError('The saved token can’t be read. Replace it in settings');
	}
}

/** Everything but the token, which never leaves the server. */
export async function listConnections(userId: string): Promise<SentryConnectionSummary[]> {
	const rows = await db
		.select({
			id: sentryConnections.id,
			orgSlug: sentryConnections.orgSlug,
			kind: sentryConnections.kind,
			installationId: sentryConnections.installationId,
			linkCount: sql<number>`count(distinct ${sentryProjectLinks.projectId})`
		})
		.from(sentryConnections)
		.leftJoin(sentryProjectLinks, eq(sentryProjectLinks.connectionId, sentryConnections.id))
		.where(eq(sentryConnections.userId, userId))
		.groupBy(sentryConnections.id)
		.orderBy(asc(sentryConnections.orgSlug));
	return rows.map(({ installationId, linkCount, ...c }) => ({
		...c,
		linksBack: !!installationId,
		installationsUrl: installationsUrl(c.orgSlug),
		linkCount: Number(linkCount)
	}));
}

const ownConnection = (userId: string, id: string) =>
	and(eq(sentryConnections.id, id), eq(sentryConnections.userId, userId));

/** Checks the token with Sentry before saving it. */
export async function addConnection(userId: string, orgSlug: string, token: string) {
	const [existing] = await db
		.select({ id: sentryConnections.id })
		.from(sentryConnections)
		.where(and(eq(sentryConnections.userId, userId), eq(sentryConnections.orgSlug, orgSlug)))
		.limit(1);
	if (existing) throw new SentryError(`You’re already connected to ${orgSlug}. Replace its token instead`);
	const { kind } = await inspectToken(orgSlug, token);
	const id = newId();
	await db
		.insert(sentryConnections)
		.values({ id, userId, orgSlug, kind, token: sealToken(token, userId, id) });
}

/**
 * Replaces the token, sets the installation id that lets tasks show on Sentry issues, or both.
 * False if the user has no such connection.
 */
export async function updateConnection(
	userId: string,
	id: string,
	changes: { token?: string; installationId?: string }
): Promise<boolean> {
	const [row] = await db.select().from(sentryConnections).where(ownConnection(userId, id)).limit(1);
	if (!row) return false;
	const token = changes.token ?? tokenOf(row);
	const { kind, canWrite } = await inspectToken(row.orgSlug, token);

	let installationId: string | null = null;
	if (changes.installationId) {
		if (kind !== 'integration') throw new SentryError('Only an internal integration has an installation ID');
		if (!canWrite)
			throw new SentryError('To show tasks on Sentry issues, give the integration Issue & Event: Read & Write');
		if (!(await ownsInstallation(row.orgSlug, token, changes.installationId)))
			throw new SentryError('That installation ID isn’t for this integration');
		installationId = changes.installationId;
	} else if (row.installationId && kind === 'integration' && canWrite) {
		// A new token for the same integration keeps working with the saved id.
		if (await ownsInstallation(row.orgSlug, token, row.installationId)) installationId = row.installationId;
	}
	await db
		.update(sentryConnections)
		.set({ kind, installationId, ...(changes.token ? { token: sealToken(token, userId, id) } : {}) })
		.where(ownConnection(userId, id));
	return true;
}

export async function removeConnection(userId: string, id: string) {
	await db.delete(sentryConnections).where(ownConnection(userId, id));
}

// ─── Project links ──────────────────────────────────────────────────────────
type Link = typeof sentryProjectLinks.$inferSelect;
interface LinkWithConnection {
	link: Link;
	/** Null if it was removed, or whoever added it is no longer an owner of the project. */
	connection: Connection | null;
}

async function linksWithConnections(projectIds: string[]): Promise<LinkWithConnection[]> {
	if (!projectIds.length) return [];
	const rows = await db
		.select({ link: sentryProjectLinks, connection: sentryConnections, role: projectMembers.role })
		.from(sentryProjectLinks)
		.leftJoin(sentryConnections, eq(sentryConnections.id, sentryProjectLinks.connectionId))
		.leftJoin(
			projectMembers,
			and(
				eq(projectMembers.projectId, sentryProjectLinks.projectId),
				eq(projectMembers.userId, sentryConnections.userId)
			)
		)
		.where(inArray(sentryProjectLinks.projectId, projectIds))
		.orderBy(asc(sentryProjectLinks.orgSlug), asc(sentryProjectLinks.sentryProjectSlug));
	return rows.map((r) => ({ link: r.link, connection: r.role === 'owner' ? r.connection : null }));
}

export async function listLinks(projectId: string): Promise<SentryProjectLink[]> {
	return (await linksWithConnections([projectId])).map(({ link, connection }) => ({
		id: link.id,
		orgSlug: link.orgSlug,
		projectSlug: link.sentryProjectSlug,
		available: !!connection
	}));
}

export interface LinkableProjects {
	connectionId: string;
	orgSlug: string;
	projects: { id: string; slug: string; name: string }[];
	error?: string;
}

/** The Sentry projects each of the user's connections can see. */
export async function listLinkableProjects(userId: string): Promise<LinkableProjects[]> {
	const connections = await db
		.select()
		.from(sentryConnections)
		.where(eq(sentryConnections.userId, userId))
		.orderBy(asc(sentryConnections.orgSlug));
	return Promise.all(
		connections.map(async (c) => {
			const base = { connectionId: c.id, orgSlug: c.orgSlug };
			try {
				return { ...base, projects: await listProjects(c.orgSlug, tokenOf(c)) };
			} catch (e) {
				if (!(e instanceof SentryError)) throw e;
				return { ...base, projects: [], error: e.message };
			}
		})
	);
}

/** Link a Sentry project using the user's own connection, or revive a link that lost its connection. */
export async function linkProject(
	projectId: string,
	userId: string,
	input: { connectionId: string; sentryProjectId: string }
) {
	const [connection] = await db
		.select()
		.from(sentryConnections)
		.where(ownConnection(userId, input.connectionId))
		.limit(1);
	if (!connection) throw new SentryError('That Sentry connection no longer exists');
	const token = tokenOf(connection);
	const project = (await listProjects(connection.orgSlug, token)).find(
		(p) => p.id === input.sentryProjectId
	);
	if (!project) throw new SentryError('The connection can’t see that Sentry project');
	// Being listed doesn't mean the token may read its issues.
	await listUnresolvedIssues(connection.orgSlug, token, [project.id]);

	const values = {
		connectionId: connection.id,
		orgSlug: connection.orgSlug,
		sentryProjectSlug: project.slug
	};
	// A Sentry project already linked elsewhere is left alone, even if two people link it at once.
	const here = eq(sentryProjectLinks.projectId, projectId);
	const same = eq(sentryProjectLinks.sentryProjectId, project.id);
	await db
		.insert(sentryProjectLinks)
		.ignore()
		.values({ id: newId(), projectId, sentryProjectId: project.id, ...values });
	const [link] = await db
		.select({ id: sentryProjectLinks.id })
		.from(sentryProjectLinks)
		.where(and(here, same))
		.limit(1);
	if (!link) throw new SentryError(`${project.slug} is already linked to another Duet project`);
	await db.update(sentryProjectLinks).set(values).where(eq(sentryProjectLinks.id, link.id));
}

export async function unlinkProject(projectId: string, linkId: string) {
	await db
		.delete(sentryProjectLinks)
		.where(and(eq(sentryProjectLinks.projectId, projectId), eq(sentryProjectLinks.id, linkId)));
}

// ─── Issues ─────────────────────────────────────────────────────────────────
const CACHE_MS = 60_000;
type IssueList = { issues: SentryIssue[]; more: boolean } | { error: string };

// Short cache per connection and set of projects, shared by everyone viewing them. The token's
// ciphertext is part of the key so replacing it takes effect at once. Holds promises, so
// simultaneous requests share one call to Sentry.
const cache = new Map<string, { at: number; result: Promise<IssueList> }>();

function unresolvedIssues(connection: Connection, projectIds: string[]): Promise<IssueList> {
	const key = [connection.id, connection.token, ...[...projectIds].sort()].join('\n');
	const hit = cache.get(key);
	if (hit && Date.now() - hit.at < CACHE_MS) return hit.result;
	const result = (async (): Promise<IssueList> => {
		try {
			return await listUnresolvedIssues(connection.orgSlug, tokenOf(connection), projectIds);
		} catch (e) {
			if (e instanceof SentryError) return { error: e.message };
			console.error('[sentry] Listing issues failed', e);
			return { error: 'Something went wrong' };
		}
	})();
	if (cache.size > 500) cache.clear();
	cache.set(key, { at: Date.now(), result });
	return result;
}

export interface ProjectIssues {
	linked: boolean;
	issues: SentryIssue[];
	/** The link each Sentry project's issues come through, by Sentry project id. */
	linkIds: Record<string, string>;
	/** There are more unresolved issues than were fetched. */
	more: boolean;
	/** Why some or all of the linked projects' issues are missing. */
	problems: string[];
	/** Every linked project failed, so there's nothing to count. */
	unavailable: boolean;
}

/** Unresolved issues across everything linked to a Duet project, most recently seen first. */
export async function projectIssues(projectId: string): Promise<ProjectIssues> {
	const links = await linksWithConnections([projectId]);
	const problems: string[] = [];
	const groups = new Map<string, { connection: Connection; projectIds: string[] }>();
	for (const { link, connection } of links) {
		if (!connection) {
			problems.push(`${link.sentryProjectSlug}: its Sentry connection was removed`);
			continue;
		}
		const group = groups.get(connection.id) ?? { connection, projectIds: [] };
		group.projectIds.push(link.sentryProjectId);
		groups.set(connection.id, group);
	}
	const issues: SentryIssue[] = [];
	let more = false;
	let loaded = 0;
	await Promise.all(
		[...groups.values()].map(async ({ connection, projectIds }) => {
			const result = await unresolvedIssues(connection, projectIds);
			if ('error' in result) problems.push(`${connection.orgSlug}: ${result.error}`);
			else {
				loaded++;
				issues.push(...result.issues);
				more ||= result.more;
			}
		})
	);
	issues.sort((a, b) => Date.parse(b.lastSeen ?? '') - Date.parse(a.lastSeen ?? '') || 0);
	return {
		linked: links.length > 0,
		issues,
		linkIds: Object.fromEntries(links.map(({ link }) => [link.sentryProjectId, link.id])),
		more,
		problems,
		unavailable: links.length > 0 && !loaded
	};
}

/** The current task for each issue: one that's still open. Closed or deleted ones don't count. */
export async function currentTasks(
	issueIds: string[],
	userId: string
): Promise<Record<string, SentryIssueTask>> {
	if (!issueIds.length) return {};
	const rows = await db
		.select({
			issueId: sentryIssueTasks.sentryIssueId,
			id: todos.id,
			title: todos.title,
			projectId: projects.id,
			slug: projects.slug,
			projectName: projects.name,
			role: projectMembers.role
		})
		.from(sentryIssueTasks)
		.innerJoin(todos, eq(todos.id, sentryIssueTasks.todoId))
		.innerJoin(projects, eq(projects.id, todos.projectId))
		.leftJoin(
			projectMembers,
			and(eq(projectMembers.projectId, projects.id), eq(projectMembers.userId, userId))
		)
		.where(
			and(
				inArray(sentryIssueTasks.sentryIssueId, issueIds),
				eq(todos.completed, false),
				isNull(todos.deletedAt)
			)
		);
	return Object.fromEntries(
		rows.map(({ issueId, role, ...task }) => [
			issueId,
			// The task may have been moved to a project this user isn't in.
			role ? task : { ...task, title: '', slug: null, projectName: '' }
		])
	);
}

export type ResolvedIssue =
	| {
			issue: SentryIssue;
			linkId: string;
			project: { id: string; slug: string; name: string };
			canEdit: boolean;
			task: SentryIssueTask | null;
	  }
	| { error: string };

/** Find the issue a Sentry URL points at, and the Duet project it belongs to, for this user. */
export async function resolveIssueUrl(userId: string, url: string): Promise<ResolvedIssue> {
	const parsed = parseSentryIssueUrl(url, sentryHost());
	if (!parsed) return { error: 'That isn’t a link to a Sentry issue' };

	const memberships = await db
		.select({ id: projects.id, slug: projects.slug, name: projects.name, role: projectMembers.role })
		.from(projectMembers)
		.innerJoin(projects, eq(projects.id, projectMembers.projectId))
		.where(eq(projectMembers.userId, userId));
	const byId = new Map(memberships.map((m) => [m.id, m]));
	const links = (await linksWithConnections([...byId.keys()])).filter(
		(l) => l.link.orgSlug === parsed.org
	);
	const connections = new Map(
		links.flatMap((l) => (l.connection ? [[l.connection.id, l.connection] as const] : []))
	);
	if (!connections.size)
		return {
			error: links.length
				? `The Sentry connection for ${parsed.org} was removed. An owner needs to link the project again`
				: `None of your Duet projects are linked to a Sentry project in ${parsed.org}`
		};

	let failure = '';
	for (const connection of connections.values()) {
		let issue: SentryIssue;
		try {
			issue = await getIssue(parsed.org, tokenOf(connection), parsed.issue);
		} catch (e) {
			if (!(e instanceof SentryError)) throw e;
			failure = e.message;
			continue;
		}
		const match = links.find((l) => l.link.sentryProjectId === issue.project.id && l.connection);
		// Says nothing else about the issue: this user may not have access to it in Sentry.
		if (!match) {
			failure = 'That issue’s Sentry project isn’t linked to any of your Duet projects';
			continue;
		}
		const { role, ...project } = byId.get(match.link.projectId)!;
		const task = (await currentTasks([issue.id], userId))[issue.id] ?? null;
		return { issue, linkId: match.link.id, project, canEdit: canEdit(role as Role), task };
	}
	return { error: failure };
}

// ─── Tasks from issues ──────────────────────────────────────────────────────
function describeIssue(issue: SentryIssue): string {
	const date = (iso: string | null) =>
		iso
			? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
			: 'unknown';
	const times = `${issue.events} time${issue.events === 1 ? '' : 's'}`;
	const users = `${issue.users} user${issue.users === 1 ? '' : 's'}`;
	// The task list's notes preview leaves out code, so that goes last. (A slug needs no escaping.)
	return [
		`From Sentry issue **${issue.shortId}** in ${issue.project.slug}.`,
		'',
		`- **Level:** ${issue.level}`,
		`- **Seen:** ${times} by ${users}, first on ${date(issue.firstSeen)}, last on ${date(issue.lastSeen)}`,
		...(issue.culprit ? [`- **Where:** \`${issue.culprit.replace(/[`\r\n]+/g, ' ').trim()}\``] : [])
	].join('\n');
}

// One creation at a time per issue, so a double click or two people can't make two tasks.
// In-process like realtime.ts: Duet runs as a single node.
const creating = new Map<string, Promise<unknown>>();
async function exclusively<T>(key: string, run: () => Promise<T>): Promise<T> {
	const before = creating.get(key) ?? Promise.resolve();
	const turn = before.then(run, run);
	creating.set(key, turn);
	try {
		return await turn;
	} finally {
		if (creating.get(key) === turn) creating.delete(key);
	}
}

export interface IssueTaskResult {
	task: SentryIssueTask;
	created: boolean;
	/** Whether the task was added to the Sentry issue; null if the connection can't do that. */
	linkedBack: boolean | null;
}

/** Create a task for an issue in the project it's linked to, or return the one it already has. */
export async function createTaskFromIssue(
	projectId: string,
	userId: string,
	input: { linkId: string; issueId: string }
): Promise<IssueTaskResult> {
	const found = (await linksWithConnections([projectId])).find((l) => l.link.id === input.linkId);
	if (!found) throw new SentryError('That Sentry project is no longer linked');
	const { link, connection } = found;
	if (!connection) throw new SentryError('The Sentry connection was removed. An owner needs to link the project again');
	const token = tokenOf(connection);
	const issue = await getIssue(connection.orgSlug, token, input.issueId);
	if (issue.project.id !== link.sentryProjectId)
		throw new SentryError('That issue isn’t in the linked Sentry project');

	return exclusively(issue.id, async () => {
		const existing = (await currentTasks([issue.id], userId))[issue.id];
		if (existing) return { task: existing, created: false, linkedBack: null };

		const { id } = await createTodo(projectId, userId, {
			title: issue.title,
			description: describeIssue(issue)
		});
		await db
			.insert(sentryIssueTasks)
			.values({ sentryIssueId: issue.id, todoId: id })
			.onDuplicateKeyUpdate({ set: { todoId: id, updatedAt: new Date() } });
		if (issue.url) await addUrlLink(id, { url: issue.url, title: `Sentry ${issue.shortId}` }, userId);
		const task = (await currentTasks([issue.id], userId))[issue.id];

		let linkedBack: boolean | null = null;
		if (connection.installationId && task.slug) {
			const origin = process.env.BETTER_AUTH_URL ?? 'http://localhost:5180';
			try {
				await linkIssueToTask(token, connection.installationId, issue.id, {
					url: new URL(`/app/${task.slug}?task=${id}`, origin).href,
					projectName: task.projectName,
					id
				});
				linkedBack = true;
			} catch (e) {
				// The task exists either way; the caller says the link back is missing.
				console.warn('[sentry] Linking a task back to its issue failed:', (e as Error).message);
				linkedBack = false;
			}
		}
		return { task, created: true, linkedBack };
	});
}
