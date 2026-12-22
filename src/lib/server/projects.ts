import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { db } from './db';
import {
	projects,
	projectMembers,
	projectFolders,
	projectInvites,
	todos,
	ROW_FIELDS,
	type Role,
	type ProjectFont,
	type ProjectStatus,
	type RowField
} from './db/app.schema';
import { user } from './db/auth.schema';
import { newId, newToken, slugify } from './ids';
import { putObject, deleteObject } from './storage';
import { sendProjectInviteEmail } from './email';
import { heldSql } from './waiting';
import { buildSidebar, type ProjectFolder, type SidebarItem } from '../sidebar';
import { LIST_WIDTH } from '../palette';

// `description` is a TEXT column (65,535-byte capacity); cap well under the worst-case
// utf8mb4 limit (~16,383 chars at 4 bytes/char) so an oversized value is silently
// truncated instead of throwing an uncaught "Data too long" error from MySQL.
const MAX_DESCRIPTION_LEN = 15000;

/** `icon` is varchar(16); truncate by code point so a surrogate pair (e.g. an emoji)
 *  can't be split in half, and fall back to the default when empty. */
function truncateIcon(icon: string | null | undefined): string {
	return Array.from(icon || '📋').slice(0, 16).join('') || '📋';
}

export interface ProjectSummary {
	id: string;
	slug: string;
	name: string;
	description: string | null;
	color: string;
	/** Optional gradient accent; when set it fills surfaces that can show an image. */
	accentGradient: string | null;
	icon: string;
	/** Uploaded image icon, shown in place of the emoji `icon` when set. */
	iconUrl: string | null;
	font: ProjectFont;
	status: ProjectStatus;
	/** URL whose JSON `version` is shown on the project, if set. */
	versionUrl: string | null;
	role: Role;
	/** The user's sidebar folder for the project, if any. */
	folderId: string | null;
	sortOrder: number;
	/** The project's setting, or the user's default when the project leaves it unset. */
	countSubtasks: boolean;
	/** Open tasks, counting subtasks only if `countSubtasks` is set. */
	openCount: number;
	/** `openCount` without the tasks on hold or waiting on another open task: what the sidebar shows. */
	activeCount: number;
	totalCount: number;
}

/** A user's account-wide settings for projects that leave their own unset. */
export interface ProjectDefaults {
	listWidth: number;
	countSubtasks: boolean;
}

export function projectDefaultsFor(u: {
	defaultListWidth?: number | null;
	defaultCountSubtasks?: boolean | null;
}): ProjectDefaults {
	return {
		listWidth: u.defaultListWidth ?? LIST_WIDTH.default,
		countSubtasks: u.defaultCountSubtasks ?? true
	};
}

/** Parse the stored comma-separated list, dropping fields that no longer exist. */
export function parseHiddenFields(raw: string | null | undefined): RowField[] {
	return (raw ?? '').split(',').filter((f): f is RowField => ROW_FIELDS.includes(f as RowField));
}

/** All projects the user belongs to, with their role and task counts. */
export async function listUserProjects(
	userId: string,
	defaults: ProjectDefaults
): Promise<ProjectSummary[]> {
	const rows = await db
		.select({
			project: projects,
			role: projectMembers.role,
			folderId: projectMembers.folderId,
			sortOrder: projectMembers.sortOrder
		})
		.from(projectMembers)
		.innerJoin(projects, eq(projects.id, projectMembers.projectId))
		.where(eq(projectMembers.userId, userId))
		.orderBy(asc(projectMembers.sortOrder), asc(projects.createdAt));

	const ids = rows.map((r) => r.project.id);
	const counts = ids.length
		? await db
				.select({
					projectId: todos.projectId,
					open: sql<number>`sum(case when ${todos.completed} = false then 1 else 0 end)`,
					openRoots: sql<number>`sum(case when ${todos.completed} = false and ${todos.parentId} is null then 1 else 0 end)`,
					active: sql<number>`sum(case when ${todos.completed} = false and not ${heldSql()} then 1 else 0 end)`,
					activeRoots: sql<number>`sum(case when ${todos.completed} = false and not ${heldSql()} and ${todos.parentId} is null then 1 else 0 end)`,
					total: sql<number>`count(*)`
				})
				.from(todos)
				.where(and(inArray(todos.projectId, ids), isNull(todos.deletedAt)))
				.groupBy(todos.projectId)
		: [];

	const countMap = new Map(counts.map((c) => [c.projectId, c]));

	return rows.map((r) => {
		const c = countMap.get(r.project.id);
		const countSubtasks = r.project.countSubtasks ?? defaults.countSubtasks;
		return {
			id: r.project.id,
			slug: r.project.slug,
			name: r.project.name,
			description: r.project.description,
			color: r.project.color,
			accentGradient: r.project.accentGradient,
			icon: r.project.icon,
			iconUrl: projectIconUrl(r.project),
			font: r.project.font,
			status: r.project.status,
			versionUrl: r.project.versionUrl,
			role: r.role,
			folderId: r.folderId,
			sortOrder: r.sortOrder,
			countSubtasks,
			openCount: Number((countSubtasks ? c?.open : c?.openRoots) ?? 0),
			activeCount: Number((countSubtasks ? c?.active : c?.activeRoots) ?? 0),
			totalCount: Number(c?.total ?? 0)
		};
	});
}

/** Returns the user's role on a project, or null if they're not a member. */
export async function getMembership(userId: string, projectId: string): Promise<Role | null> {
	const [row] = await db
		.select({ role: projectMembers.role })
		.from(projectMembers)
		.where(and(eq(projectMembers.userId, userId), eq(projectMembers.projectId, projectId)))
		.limit(1);
	return row?.role ?? null;
}

/**
 * The project as the user sees it: `listWidth` and `countSubtasks` fall back to their
 * defaults, while `*Setting` hold the project's own values (null = use the default).
 */
export async function getProjectBySlugForUser(
	userId: string,
	slug: string,
	defaults: ProjectDefaults
) {
	const [row] = await db
		.select({ project: projects, role: projectMembers.role })
		.from(projects)
		.innerJoin(
			projectMembers,
			and(eq(projectMembers.projectId, projects.id), eq(projectMembers.userId, userId))
		)
		.where(eq(projects.slug, slug))
		.limit(1);
	return row
		? {
				...row.project,
				iconUrl: projectIconUrl(row.project),
				hiddenFields: parseHiddenFields(row.project.hiddenFields),
				listWidth: row.project.listWidth ?? defaults.listWidth,
				listWidthSetting: row.project.listWidth,
				countSubtasks: row.project.countSubtasks ?? defaults.countSubtasks,
				countSubtasksSetting: row.project.countSubtasks,
				role: row.role
			}
		: null;
}

/** Same shape as {@link getProjectBySlugForUser}, keyed by id for callers that already
 *  know the project (and have separately checked membership). */
export async function getProjectById(projectId: string, defaults: ProjectDefaults) {
	const [row] = await db.select().from(projects).where(eq(projects.id, projectId)).limit(1);
	return row
		? {
				...row,
				iconUrl: projectIconUrl(row),
				hiddenFields: parseHiddenFields(row.hiddenFields),
				listWidth: row.listWidth ?? defaults.listWidth,
				listWidthSetting: row.listWidth,
				countSubtasks: row.countSubtasks ?? defaults.countSubtasks,
				countSubtasksSetting: row.countSubtasks
			}
		: null;
}

interface CreateProjectInput {
	name: string;
	description?: string | null;
	color?: string;
	/** null (or absent) clears the gradient, leaving a plain solid accent. */
	accentGradient?: string | null;
	icon?: string;
	font?: ProjectFont;
	status?: ProjectStatus;
}

export async function createProject(userId: string, input: CreateProjectInput) {
	const id = newId();
	const slug = slugify(input.name);
	const sortOrder = await nextSidebarOrder(userId);

	await db.insert(projects).values({
		id,
		slug,
		name: input.name.trim().slice(0, 160),
		description: input.description?.trim().slice(0, MAX_DESCRIPTION_LEN) || null,
		color: input.color || '#6366f1',
		accentGradient: input.accentGradient || null,
		icon: truncateIcon(input.icon),
		font: input.font || 'sans',
		status: input.status || 'not_started',
		ownerId: userId
	});

	await db.insert(projectMembers).values({
		id: newId(),
		projectId: id,
		userId,
		role: 'owner',
		sortOrder
	});

	return { id, slug };
}

export async function updateProject(
	projectId: string,
	patch: Partial<
		Pick<
			CreateProjectInput,
			'name' | 'description' | 'color' | 'accentGradient' | 'icon' | 'font' | 'status'
		>
	> & {
		hiddenFields?: RowField[];
		/** null resets these to the account default. */
		listWidth?: number | null;
		countSubtasks?: boolean | null;
		/** Already validated with {@link parseVersionUrl}; null clears it. */
		versionUrl?: string | null;
	}
) {
	const values: Record<string, unknown> = {};
	if (patch.name !== undefined) values.name = patch.name.trim().slice(0, 160);
	if (patch.description !== undefined)
		values.description = patch.description?.trim().slice(0, MAX_DESCRIPTION_LEN) || null;
	if (patch.color !== undefined) values.color = patch.color;
	if (patch.accentGradient !== undefined) values.accentGradient = patch.accentGradient || null;
	if (patch.icon !== undefined) values.icon = truncateIcon(patch.icon);
	if (patch.font !== undefined) values.font = patch.font;
	if (patch.status !== undefined) values.status = patch.status;
	if (patch.hiddenFields !== undefined)
		values.hiddenFields = patch.hiddenFields.filter((f) => ROW_FIELDS.includes(f)).join(',');
	if (patch.listWidth !== undefined) values.listWidth = patch.listWidth;
	if (patch.countSubtasks !== undefined) values.countSubtasks = patch.countSubtasks;
	if (patch.versionUrl !== undefined) values.versionUrl = patch.versionUrl;
	if (Object.keys(values).length === 0) return;
	await db.update(projects).set(values).where(eq(projects.id, projectId));
}

export async function deleteProject(projectId: string) {
	const iconKey = await getProjectIconKey(projectId);
	await db.delete(projects).where(eq(projects.id, projectId));
	if (iconKey) await deleteIconIfUnused(iconKey);
}

// ─── Image icons ────────────────────────────────────────────────────────────
export const ICON_EXT: Record<string, string> = {
	'image/svg+xml': 'svg',
	'image/png': 'png',
	'image/jpeg': 'jpg',
	'image/gif': 'gif',
	'image/webp': 'webp',
	'image/avif': 'avif'
};
const ICON_MAX_MB = 2;

/** The key's unique filename doubles as a cache-buster, so the URL changes with the image. */
export function projectIconUrl(p: { id: string; iconKey: string | null }): string | null {
	if (!p.iconKey) return null;
	return `/api/projects/${p.id}/icon?v=${encodeURIComponent(p.iconKey.split('/').pop()!)}`;
}

/** Returns an error message if `file` can't be used as a project icon. */
export function validateIconFile(file: File): string | null {
	if (!ICON_EXT[file.type]) return 'Icons must be an SVG, PNG, JPEG, GIF, WebP or AVIF image';
	if (file.size > ICON_MAX_MB * 1024 * 1024) return `Icons must be under ${ICON_MAX_MB}MB`;
	return null;
}

/** Replace (or with `null`, remove) a project's image icon, cleaning up the old object. */
export async function setProjectIcon(projectId: string, file: File | null) {
	const oldKey = await getProjectIconKey(projectId);
	let key: string | null = null;
	if (file) {
		key = `project-icons/${projectId}/${newId()}.${ICON_EXT[file.type]}`;
		await putObject(key, new Uint8Array(await file.arrayBuffer()), file.type);
	}
	await db.update(projects).set({ iconKey: key }).where(eq(projects.id, projectId));
	if (oldKey) await deleteIconIfUnused(oldKey);
}

/** Point a project at another project's image icon. Both then share one stored object. */
export async function shareProjectIcon(projectId: string, sourceId: string) {
	const oldKey = await db.transaction(async (tx) => {
		// Locking the source stops its image being replaced (and deleted) before we reference it.
		const rows = await tx
			.select({ id: projects.id, iconKey: projects.iconKey })
			.from(projects)
			.where(inArray(projects.id, [projectId, sourceId]))
			.for('update');
		const key = rows.find((r) => r.id === sourceId)?.iconKey;
		const current = rows.find((r) => r.id === projectId)?.iconKey;
		if (!key || key === current) return null;
		await tx.update(projects).set({ iconKey: key }).where(eq(projects.id, projectId));
		return current;
	});
	if (oldKey) await deleteIconIfUnused(oldKey);
}

/** Delete a stored icon, unless another project still shares it. */
async function deleteIconIfUnused(key: string) {
	const [used] = await db
		.select({ id: projects.id })
		.from(projects)
		.where(eq(projects.iconKey, key))
		.limit(1);
	if (!used) await deleteObject(key);
}

export async function getProjectIconKey(projectId: string): Promise<string | null> {
	const [row] = await db
		.select({ iconKey: projects.iconKey })
		.from(projects)
		.where(eq(projects.id, projectId));
	return row?.iconKey ?? null;
}

// ─── Sidebar folders ────────────────────────────────────────────────────────
export async function listUserFolders(userId: string): Promise<ProjectFolder[]> {
	return db
		.select({
			id: projectFolders.id,
			name: projectFolders.name,
			sortOrder: projectFolders.sortOrder,
			collapsed: projectFolders.collapsed
		})
		.from(projectFolders)
		.where(eq(projectFolders.userId, userId))
		.orderBy(asc(projectFolders.sortOrder), asc(projectFolders.createdAt));
}

/** The user's whole sidebar arrangement, archived projects included. */
async function getSidebar(userId: string): Promise<SidebarItem[]> {
	const [folders, members] = await Promise.all([
		listUserFolders(userId),
		db
			.select({
				id: projectMembers.projectId,
				folderId: projectMembers.folderId,
				sortOrder: projectMembers.sortOrder
			})
			.from(projectMembers)
			.innerJoin(projects, eq(projects.id, projectMembers.projectId))
			.where(eq(projectMembers.userId, userId))
			.orderBy(asc(projectMembers.sortOrder), asc(projects.createdAt))
	]);
	return buildSidebar(folders, members);
}

/** A sortOrder that puts a new top-level item at the bottom of the user's sidebar. */
async function nextSidebarOrder(userId: string): Promise<number> {
	const [[folderMax], [projectMax]] = await Promise.all([
		db
			.select({ max: sql<number>`coalesce(max(${projectFolders.sortOrder}), 0)` })
			.from(projectFolders)
			.where(eq(projectFolders.userId, userId)),
		db
			.select({ max: sql<number>`coalesce(max(${projectMembers.sortOrder}), 0)` })
			.from(projectMembers)
			.where(and(eq(projectMembers.userId, userId), isNull(projectMembers.folderId)))
	]);
	return Math.max(Number(folderMax?.max ?? 0), Number(projectMax?.max ?? 0)) + 1;
}

/** Create a folder at the bottom of the user's sidebar. */
export async function createFolder(userId: string, name: string): Promise<ProjectFolder> {
	const folder = {
		id: newId(),
		name: name.trim().slice(0, 80),
		sortOrder: await nextSidebarOrder(userId),
		collapsed: false
	};
	await db.insert(projectFolders).values({ ...folder, userId });
	return folder;
}

/** Rename or collapse/expand one of the user's folders. Returns false if it isn't theirs. */
export async function updateFolder(
	userId: string,
	folderId: string,
	patch: { name?: string; collapsed?: boolean }
): Promise<boolean> {
	const values: Record<string, unknown> = {};
	if (patch.name !== undefined) values.name = patch.name.trim().slice(0, 80);
	if (patch.collapsed !== undefined) values.collapsed = patch.collapsed;
	const [res] = await db
		.update(projectFolders)
		.set(values)
		.where(and(eq(projectFolders.id, folderId), eq(projectFolders.userId, userId)));
	return res.affectedRows > 0;
}

/** Delete a folder, leaving its projects at the top level where the folder was. */
export async function deleteFolder(userId: string, folderId: string): Promise<boolean> {
	const sidebar = await getSidebar(userId);
	const index = sidebar.findIndex((i) => i.type === 'folder' && i.id === folderId);
	if (index < 0) return false;
	const folder = sidebar[index] as Extract<SidebarItem, { type: 'folder' }>;
	sidebar.splice(index, 1, ...folder.projectIds.map((id) => ({ type: 'project' as const, id })));
	await saveSidebar(userId, sidebar);
	await db
		.delete(projectFolders)
		.where(and(eq(projectFolders.id, folderId), eq(projectFolders.userId, userId)));
	return true;
}

/**
 * Persist the user's sidebar arrangement. Folders and projects that aren't the user's
 * are ignored, as are any of theirs left out (e.g. archived projects keep their place).
 */
export async function saveSidebar(userId: string, items: SidebarItem[]) {
	const [folders, members] = await Promise.all([
		db.select({ id: projectFolders.id }).from(projectFolders).where(eq(projectFolders.userId, userId)),
		db
			.select({ id: projectMembers.projectId })
			.from(projectMembers)
			.where(eq(projectMembers.userId, userId))
	]);
	const folderIds = new Set(folders.map((f) => f.id));
	const projectIds = new Set(members.map((m) => m.id));

	const placements: { projectId: string; folderId: string | null; sortOrder: number }[] = [];
	const folderOrders: { id: string; sortOrder: number }[] = [];
	items.forEach((item, i) => {
		if (item.type === 'project') {
			if (projectIds.has(item.id)) placements.push({ projectId: item.id, folderId: null, sortOrder: i });
		} else if (folderIds.has(item.id)) {
			folderOrders.push({ id: item.id, sortOrder: i });
			item.projectIds.forEach((pid, j) => {
				if (projectIds.has(pid)) placements.push({ projectId: pid, folderId: item.id, sortOrder: j });
			});
		}
	});

	await db.transaction(async (tx) => {
		for (const f of folderOrders) {
			await tx
				.update(projectFolders)
				.set({ sortOrder: f.sortOrder })
				.where(and(eq(projectFolders.id, f.id), eq(projectFolders.userId, userId)));
		}
		for (const p of placements) {
			await tx
				.update(projectMembers)
				.set({ folderId: p.folderId, sortOrder: p.sortOrder })
				.where(and(eq(projectMembers.userId, userId), eq(projectMembers.projectId, p.projectId)));
		}
	});
}

// ─── Members & invites ──────────────────────────────────────────────────────
export interface MemberRow {
	userId: string;
	name: string;
	email: string;
	image: string | null;
	role: Role;
	isAi: boolean;
}

export async function listMembers(projectId: string): Promise<MemberRow[]> {
	return db
		.select({
			userId: user.id,
			name: user.name,
			email: user.email,
			image: user.image,
			role: projectMembers.role,
			isAi: user.isAi
		})
		.from(projectMembers)
		.innerJoin(user, eq(user.id, projectMembers.userId))
		.where(eq(projectMembers.projectId, projectId))
		.orderBy(asc(projectMembers.createdAt));
}

// The AI pseudo-member is a single, shared user row (not one per project) so it
// can be added to any project's member list and picked as a task assignee
// through the exact same plumbing as a human member.
const AI_USER_EMAIL = 'ai@duet.internal';

async function getOrCreateAiUser(): Promise<typeof user.$inferSelect> {
	const [existing] = await db.select().from(user).where(eq(user.isAi, true)).limit(1);
	if (existing) return existing;

	const row = {
		id: newId(),
		name: 'AI',
		email: AI_USER_EMAIL,
		emailVerified: true,
		isAi: true
	};
	await db
		.insert(user)
		.values(row)
		.onDuplicateKeyUpdate({ set: { isAi: true } });
	const [created] = await db.select().from(user).where(eq(user.email, AI_USER_EMAIL)).limit(1);
	return created;
}

/** Adds the shared AI user as an editor on `projectId`, creating it first if needed. */
export async function enableAiMember(projectId: string): Promise<MemberRow> {
	const aiUser = await getOrCreateAiUser();
	const already = await getMembership(aiUser.id, projectId);
	if (!already) {
		await db.insert(projectMembers).values({ id: newId(), projectId, userId: aiUser.id, role: 'editor' });
	}
	return {
		userId: aiUser.id,
		name: aiUser.name,
		email: aiUser.email,
		image: aiUser.image,
		role: 'editor',
		isAi: true
	};
}

export async function listInvites(projectId: string) {
	return db
		.select()
		.from(projectInvites)
		.where(eq(projectInvites.projectId, projectId))
		.orderBy(asc(projectInvites.createdAt));
}

export type AddMemberResult =
	| { status: 'added'; member: MemberRow }
	| { status: 'invited'; email: string }
	| { status: 'exists' }
	| { status: 'self' };

export async function addMemberByEmail(
	projectId: string,
	inviterId: string,
	email: string,
	role: Role,
	/** Request origin, used to build the absolute invite-acceptance link in the email. */
	origin: string
): Promise<AddMemberResult> {
	const normalized = email.trim().toLowerCase();

	const [existingUser] = await db
		.select()
		.from(user)
		.where(eq(user.email, normalized))
		.limit(1);

	if (existingUser) {
		if (existingUser.id === inviterId) return { status: 'self' };
		const already = await getMembership(existingUser.id, projectId);
		if (already) return { status: 'exists' };
		await db.insert(projectMembers).values({
			id: newId(),
			projectId,
			userId: existingUser.id,
			role
		});
		return {
			status: 'added',
			member: {
				userId: existingUser.id,
				name: existingUser.name,
				email: existingUser.email,
				image: existingUser.image,
				role,
				isAi: false
			}
		};
	}

	// No account yet — record a pending invite (upsert by project+email).
	const token = newToken();
	const expiresAt = new Date(Date.now() + 1000 * 60 * 60 * 24 * 14);
	await db
		.insert(projectInvites)
		.values({ id: newId(), projectId, email: normalized, role, token, invitedById: inviterId, expiresAt })
		.onDuplicateKeyUpdate({ set: { role, token, expiresAt } });

	const [[inviter], [project]] = await Promise.all([
		db.select({ name: user.name }).from(user).where(eq(user.id, inviterId)).limit(1),
		db.select({ name: projects.name }).from(projects).where(eq(projects.id, projectId)).limit(1)
	]);
	await sendProjectInviteEmail({
		email: normalized,
		inviterName: inviter?.name || 'A teammate',
		projectName: project?.name || 'a project',
		url: `${origin}/invite/${token}`
	});
	return { status: 'invited', email: normalized };
}

export type RedeemInviteResult =
	| { status: 'ok'; slug: string }
	| { status: 'invalid' }
	| { status: 'wrong-email'; email: string };

/** Accept a pending invite for the signed-in user. The invite's email must match the
 *  signed-in account's email — invite links aren't bearer tokens for arbitrary accounts. */
export async function redeemInvite(
	token: string,
	userId: string,
	userEmail: string
): Promise<RedeemInviteResult> {
	const [invite] = await db
		.select()
		.from(projectInvites)
		.where(eq(projectInvites.token, token))
		.limit(1);
	if (!invite || invite.expiresAt < new Date()) return { status: 'invalid' };
	if (invite.email.toLowerCase() !== userEmail.trim().toLowerCase()) {
		return { status: 'wrong-email', email: invite.email };
	}

	const [project] = await db
		.select({ slug: projects.slug })
		.from(projects)
		.where(eq(projects.id, invite.projectId))
		.limit(1);
	if (!project) return { status: 'invalid' };

	const already = await getMembership(userId, invite.projectId);
	if (!already) {
		await db
			.insert(projectMembers)
			.values({ id: newId(), projectId: invite.projectId, userId, role: invite.role });
	}
	await db.delete(projectInvites).where(eq(projectInvites.id, invite.id));
	return { status: 'ok', slug: project.slug };
}

export async function updateMemberRole(projectId: string, userId: string, role: Role) {
	await db
		.update(projectMembers)
		.set({ role })
		.where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, userId)));
}

export async function removeMember(projectId: string, userId: string) {
	await db
		.delete(projectMembers)
		.where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, userId)));
}

export async function countOwners(projectId: string): Promise<number> {
	const [row] = await db
		.select({ n: sql<number>`count(*)` })
		.from(projectMembers)
		.where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.role, 'owner')));
	return Number(row?.n ?? 0);
}
