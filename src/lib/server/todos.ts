import { and, asc, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/mysql-core';
import { db } from './db';
import {
	todos,
	todoTags,
	todoAssignees,
	tags,
	categories,
	savedViews,
	attachments,
	todoLinks,
	todoDependencies,
	todoUpdates,
	projects,
	projectMembers,
	type Urgency,
	type Size,
	type LinkKind
} from './db/app.schema';
import { user } from './db/auth.schema';
import { newId } from './ids';
import { tracked, recordEvents, recordCreated } from './history';
import type { ImportItem, ImportRef } from '#lib/parseImport';
import { taskStatus, type ExternalDependency } from '#lib/types';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Conn = typeof db | Tx;

// `description` is a TEXT column (65,535-byte capacity); cap well under the worst-case
// utf8mb4 limit (~16,383 chars at 4 bytes/char) so an oversized value is silently
// truncated instead of throwing an uncaught "Data too long" error from MySQL.
const MAX_DESCRIPTION_LEN = 15000;

/** Live (not deleted) todos in the project. */
const liveIn = (projectId: string) => and(eq(todos.projectId, projectId), isNull(todos.deletedAt));

// ─── Task tree ──────────────────────────────────────────────────────────────
/** id → parentId for every live todo in the project. */
async function loadTree(conn: Conn, projectId: string): Promise<Map<string, string | null>> {
	const rows = await conn
		.select({ id: todos.id, parentId: todos.parentId })
		.from(todos)
		.where(liveIn(projectId));
	return new Map(rows.map((r) => [r.id, r.parentId]));
}

function childrenIndex(tree: Map<string, string | null>): Map<string, string[]> {
	const kids = new Map<string, string[]>();
	for (const [id, parentId] of tree) {
		if (!parentId) continue;
		const list = kids.get(parentId) ?? [];
		list.push(id);
		kids.set(parentId, list);
	}
	return kids;
}

/** The given ids plus all their descendants, grouped by depth below the roots. */
function subtreeLevels(tree: Map<string, string | null>, ids: string[]): string[][] {
	const kids = childrenIndex(tree);
	const seen = new Set<string>();
	const levels: string[][] = [];
	let level = ids.filter((id) => tree.has(id));
	while (level.length) {
		level = level.filter((id) => !seen.has(id));
		for (const id of level) seen.add(id);
		if (level.length) levels.push(level);
		level = level.flatMap((id) => kids.get(id) ?? []);
	}
	return levels;
}

function ancestorsOf(tree: Map<string, string | null>, id: string): string[] {
	const out: string[] = [];
	const seen = new Set([id]);
	let cur = tree.get(id);
	while (cur && !seen.has(cur)) {
		out.push(cur);
		seen.add(cur);
		cur = tree.get(cur);
	}
	return out;
}

/**
 * Check a requested parent for `todoId` (null when creating). Returns the
 * parent id, null for top level, or throws if it's outside the project or
 * would create a cycle.
 */
export async function validateParent(
	projectId: string,
	todoId: string | null,
	parentId: string | null | undefined
): Promise<string | null> {
	if (!parentId) return null;
	const tree = await loadTree(db, projectId);
	if (!tree.has(parentId)) throw new ParentError('Parent task not found');
	if (todoId && (parentId === todoId || ancestorsOf(tree, parentId).includes(todoId)))
		throw new ParentError("A task can't be nested inside itself");
	return parentId;
}

export class ParentError extends Error {}

/**
 * Set completion while keeping the tree consistent: completing a task completes
 * its whole subtree (and stops any progress on it), reopening one reopens its
 * ancestors. With `notDoing`, the tasks (and any open subtasks) are closed as
 * not doing rather than done. Returns every id whose state was considered (the
 * requested ids plus the cascade).
 */
async function setCompleted(
	conn: Conn,
	projectId: string,
	ids: string[],
	completed: boolean,
	notDoing = false
) {
	const tree = await loadTree(conn, projectId);
	const targets = completed
		? subtreeLevels(tree, ids).flat()
		: [...new Set(ids.filter((id) => tree.has(id)).flatMap((id) => [id, ...ancestorsOf(tree, id)]))];
	if (targets.length) {
		// Only flip the ones changing state, so existing completedAt stamps survive.
		await conn
			.update(todos)
			.set(
				completed
					? { completed, completedAt: new Date(), startedAt: null, testingAt: null, onHoldAt: null, notDoing }
					: { completed, completedAt: null, notDoing: false }
			)
			.where(and(inArray(todos.id, targets), eq(todos.completed, !completed)));
		// Already-closed tasks that were asked for directly switch between done and not doing.
		if (completed) await conn.update(todos).set({ notDoing }).where(inArray(todos.id, ids));
	}
	return targets;
}

/**
 * Soft-delete tasks and all their descendants; returns every deleted id. The
 * whole batch shares one stamp so it can be restored together.
 */
async function deleteSubtrees(conn: Conn, projectId: string, ids: string[], actorId: string) {
	const deleted = subtreeLevels(await loadTree(conn, projectId), ids).flat();
	if (!deleted.length) return [];
	await conn
		.update(todos)
		.set({ deletedAt: new Date(), deletedById: actorId })
		.where(inArray(todos.id, deleted));
	await recordEvents(
		conn,
		actorId,
		deleted.map((todoId) => ({ todoId, field: 'deleted' }))
	);
	return deleted;
}

/** sortOrder for a task joining `parentId`: top of the list, or top of the subtasks. */
async function siblingSortOrder(conn: Conn, projectId: string, parentId: string | null) {
	if (!parentId) {
		const [row] = await conn
			.select({ max: sql<number>`coalesce(max(${todos.sortOrder}), 0)` })
			.from(todos)
			.where(liveIn(projectId));
		return Number(row?.max ?? 0) + 1;
	}
	const [row] = await conn
		.select({ max: sql<number>`coalesce(max(${todos.sortOrder}), 0)` })
		.from(todos)
		.where(and(liveIn(projectId), eq(todos.parentId, parentId)));
	return Number(row?.max ?? 0) + 1;
}

/**
 * Ensure category/assignee/tag references actually belong to the project,
 * stripping anything that doesn't (prevents cross-project reference injection).
 */
export async function validateRefs(
	projectId: string,
	input: { categoryId?: string | null; assigneeIds?: string[]; tagIds?: string[] }
): Promise<{ categoryId: string | null; assigneeIds: string[]; tagIds: string[] }> {
	let categoryId: string | null = null;
	let assigneeIds: string[] = [];
	let tagIds: string[] = [];

	if (input.categoryId) {
		const [row] = await db
			.select({ id: categories.id })
			.from(categories)
			.where(and(eq(categories.id, input.categoryId), eq(categories.projectId, projectId)))
			.limit(1);
		categoryId = row ? input.categoryId : null;
	}
	if (input.assigneeIds?.length) {
		const members = new Set(
			(
				await db
					.select({ userId: projectMembers.userId })
					.from(projectMembers)
					.where(
						and(eq(projectMembers.projectId, projectId), inArray(projectMembers.userId, input.assigneeIds))
					)
			).map((r) => r.userId)
		);
		assigneeIds = [...new Set(input.assigneeIds)].filter((id) => members.has(id));
	}
	if (input.tagIds?.length) {
		const rows = await db
			.select({ id: tags.id })
			.from(tags)
			.where(and(eq(tags.projectId, projectId), inArray(tags.id, input.tagIds)));
		tagIds = rows.map((r) => r.id);
	}
	return { categoryId, assigneeIds, tagIds };
}

/**
 * Assignee ids from a request body: `assigneeIds` (a list), or the older single
 * `assigneeId` (null clears). Undefined when the body sets neither.
 */
export function readAssigneeIds(body: Record<string, unknown>): string[] | undefined {
	if (Array.isArray(body.assigneeIds))
		return body.assigneeIds.filter((x): x is string => typeof x === 'string' && !!x);
	if ('assigneeId' in body) return typeof body.assigneeId === 'string' && body.assigneeId ? [body.assigneeId] : [];
	return undefined;
}

export interface TodoAssignee {
	id: string;
	name: string;
	image: string | null;
	isAi: boolean;
}

export interface TodoTag {
	id: string;
	name: string;
	color: string;
}
export interface AttachmentRef {
	id: string;
	name: string | null;
	mime: string | null;
	size: number | null;
	url: string;
}
export interface TodoLink {
	id: string;
	kind: LinkKind;
	url: string | null;
	title: string | null;
	linkedTodo: {
		id: string;
		title: string;
		completed: boolean;
		deletedAt: Date | null;
		projectId: string;
		projectSlug: string;
		projectName: string;
	} | null;
}
export interface TodoItem {
	id: string;
	projectId: string;
	parentId: string | null;
	title: string;
	description: string | null;
	completed: boolean;
	completedAt: Date | null;
	notDoing: boolean;
	startedAt: Date | null;
	testingAt: Date | null;
	onHoldAt: Date | null;
	aiTouchedAt: Date | null;
	deadline: Date | null;
	urgency: Urgency | null;
	size: Size | null;
	sortOrder: number;
	categoryId: string | null;
	category: { id: string; name: string; color: string } | null;
	assigneeIds: string[];
	/** AI first, then people by name. */
	assignees: TodoAssignee[];
	createdAt: Date;
	updatedAt: Date;
	tags: TodoTag[];
	attachments: AttachmentRef[];
	links: TodoLink[];
	dependsOnIds: string[];
	externalDependencies: ExternalDependency[];
	updateCount: number;
}

export async function listTodos(projectId: string): Promise<TodoItem[]> {
	const rows = await db
		.select({
			todo: todos,
			catId: categories.id,
			catName: categories.name,
			catColor: categories.color
		})
		.from(todos)
		.leftJoin(categories, eq(categories.id, todos.categoryId))
		.where(liveIn(projectId))
		.orderBy(asc(todos.completed), desc(todos.sortOrder), desc(todos.createdAt));

	const tagRows = await db
		.select({
			todoId: todoTags.todoId,
			id: tags.id,
			name: tags.name,
			color: tags.color
		})
		.from(todoTags)
		.innerJoin(tags, eq(tags.id, todoTags.tagId))
		.innerJoin(todos, eq(todos.id, todoTags.todoId))
		.where(liveIn(projectId));

	const tagsByTodo = new Map<string, TodoTag[]>();
	for (const t of tagRows) {
		const list = tagsByTodo.get(t.todoId) ?? [];
		list.push({ id: t.id, name: t.name, color: t.color });
		tagsByTodo.set(t.todoId, list);
	}

	const assigneeRows = await db
		.select({
			todoId: todoAssignees.todoId,
			id: user.id,
			name: user.name,
			image: user.image,
			isAi: user.isAi
		})
		.from(todoAssignees)
		.innerJoin(user, eq(user.id, todoAssignees.userId))
		.innerJoin(todos, eq(todos.id, todoAssignees.todoId))
		.where(liveIn(projectId))
		.orderBy(desc(user.isAi), asc(user.name));
	const assigneesByTodo = new Map<string, TodoAssignee[]>();
	for (const a of assigneeRows) {
		const list = assigneesByTodo.get(a.todoId) ?? [];
		list.push({ id: a.id, name: a.name, image: a.image, isAi: a.isAi });
		assigneesByTodo.set(a.todoId, list);
	}

	const attachmentRows = await db
		.select({
			id: attachments.id,
			todoId: attachments.todoId,
			name: attachments.name,
			mime: attachments.mime,
			size: attachments.size
		})
		.from(attachments)
		.innerJoin(todos, eq(todos.id, attachments.todoId))
		// Files posted with an update are shown with that update, not on the task.
		.where(and(liveIn(projectId), isNull(attachments.updateId)))
		.orderBy(asc(attachments.createdAt));

	const attByTodo = new Map<string, AttachmentRef[]>();
	for (const a of attachmentRows) {
		const list = attByTodo.get(a.todoId) ?? [];
		list.push({
			id: a.id,
			name: a.name,
			mime: a.mime,
			size: a.size,
			// Every access is authorized through the app, not a public URL.
			url: `/api/projects/${projectId}/attachments/${a.id}/raw`
		});
		attByTodo.set(a.todoId, list);
	}

	const linkedTodo = alias(todos, 'linked_todo');
	const linkedProject = alias(projects, 'linked_project');
	const linkRows = await db
		.select({
			todoId: todoLinks.todoId,
			id: todoLinks.id,
			kind: todoLinks.kind,
			url: todoLinks.url,
			title: todoLinks.title,
			linkedTodoId: linkedTodo.id,
			linkedTitle: linkedTodo.title,
			linkedCompleted: linkedTodo.completed,
			linkedDeletedAt: linkedTodo.deletedAt,
			linkedProjectId: linkedProject.id,
			linkedProjectSlug: linkedProject.slug,
			linkedProjectName: linkedProject.name
		})
		.from(todoLinks)
		.innerJoin(todos, eq(todos.id, todoLinks.todoId))
		.leftJoin(linkedTodo, eq(linkedTodo.id, todoLinks.linkedTodoId))
		.leftJoin(linkedProject, eq(linkedProject.id, linkedTodo.projectId))
		.where(liveIn(projectId))
		.orderBy(asc(todoLinks.createdAt));

	const linksByTodo = new Map<string, TodoLink[]>();
	for (const l of linkRows) {
		const list = linksByTodo.get(l.todoId) ?? [];
		list.push({
			id: l.id,
			kind: l.kind,
			url: l.url,
			title: l.title,
			linkedTodo: l.linkedTodoId
				? {
						id: l.linkedTodoId,
						title: l.linkedTitle!,
						completed: l.linkedCompleted!,
						deletedAt: l.linkedDeletedAt,
						projectId: l.linkedProjectId!,
						projectSlug: l.linkedProjectSlug!,
						projectName: l.linkedProjectName!
					}
				: null
		});
		linksByTodo.set(l.todoId, list);
	}

	// Only live dependencies count; a deleted one no longer holds anything up. One in
	// another project comes with its title, status and project, since the client only
	// holds this project's tasks.
	const dependsOn = alias(todos, 'depends_on');
	const dependsOnProject = alias(projects, 'depends_on_project');
	const depRows = await db
		.select({
			todoId: todoDependencies.todoId,
			dependsOnId: todoDependencies.dependsOnId,
			title: dependsOn.title,
			completed: dependsOn.completed,
			notDoing: dependsOn.notDoing,
			startedAt: dependsOn.startedAt,
			testingAt: dependsOn.testingAt,
			onHoldAt: dependsOn.onHoldAt,
			projectId: dependsOnProject.id,
			projectSlug: dependsOnProject.slug,
			projectName: dependsOnProject.name
		})
		.from(todoDependencies)
		.innerJoin(todos, eq(todos.id, todoDependencies.todoId))
		.innerJoin(dependsOn, eq(dependsOn.id, todoDependencies.dependsOnId))
		.innerJoin(dependsOnProject, eq(dependsOnProject.id, dependsOn.projectId))
		.where(and(liveIn(projectId), isNull(dependsOn.deletedAt)));
	const updateRows = await db
		.select({ todoId: todoUpdates.todoId, n: sql<number>`count(*)`.mapWith(Number) })
		.from(todoUpdates)
		.innerJoin(todos, eq(todos.id, todoUpdates.todoId))
		.where(liveIn(projectId))
		.groupBy(todoUpdates.todoId);
	const updateCounts = new Map(updateRows.map((r) => [r.todoId, r.n]));

	const depsByTodo = new Map<string, string[]>();
	const externalDepsByTodo = new Map<string, ExternalDependency[]>();
	for (const d of depRows) {
		depsByTodo.set(d.todoId, [...(depsByTodo.get(d.todoId) ?? []), d.dependsOnId]);
		if (d.projectId === projectId) continue;
		externalDepsByTodo.set(d.todoId, [
			...(externalDepsByTodo.get(d.todoId) ?? []),
			{
				id: d.dependsOnId,
				title: d.title,
				completed: d.completed,
				status: taskStatus(d),
				projectId: d.projectId,
				projectSlug: d.projectSlug,
				projectName: d.projectName
			}
		]);
	}

	return rows.map((r) => ({
		id: r.todo.id,
		projectId: r.todo.projectId,
		parentId: r.todo.parentId,
		title: r.todo.title,
		description: r.todo.description,
		completed: r.todo.completed,
		completedAt: r.todo.completedAt,
		notDoing: r.todo.notDoing,
		startedAt: r.todo.startedAt,
		testingAt: r.todo.testingAt,
		onHoldAt: r.todo.onHoldAt,
		aiTouchedAt: r.todo.aiTouchedAt,
		deadline: r.todo.deadline,
		urgency: r.todo.urgency,
		size: r.todo.size,
		sortOrder: r.todo.sortOrder,
		categoryId: r.todo.categoryId,
		category: r.catId ? { id: r.catId, name: r.catName!, color: r.catColor! } : null,
		assigneeIds: (assigneesByTodo.get(r.todo.id) ?? []).map((a) => a.id),
		assignees: assigneesByTodo.get(r.todo.id) ?? [],
		createdAt: r.todo.createdAt,
		updatedAt: r.todo.updatedAt,
		tags: tagsByTodo.get(r.todo.id) ?? [],
		attachments: attByTodo.get(r.todo.id) ?? [],
		links: linksByTodo.get(r.todo.id) ?? [],
		dependsOnIds: depsByTodo.get(r.todo.id) ?? [],
		externalDependencies: externalDepsByTodo.get(r.todo.id) ?? [],
		updateCount: updateCounts.get(r.todo.id) ?? 0
	}));
}

export interface TodoInput {
	title: string;
	/** Must already be checked with `validateParent`. */
	parentId?: string | null;
	description?: string | null;
	categoryId?: string | null;
	/** Must already be checked with `validateRefs`. */
	assigneeIds?: string[];
	deadline?: Date | null;
	urgency?: Urgency | null;
	size?: Size | null;
	tagIds?: string[];
	completed?: boolean;
	/** Must already be checked with `validateDependencies`. */
	dependsOnIds?: string[];
}

/** Start or stop progress on tasks; starting a done task reopens it (and its ancestors). */
async function setInProgress(conn: Conn, projectId: string, ids: string[], inProgress: boolean) {
	if (!inProgress) {
		await conn.update(todos).set({ startedAt: null }).where(inArray(todos.id, ids));
		return [];
	}
	const reopened = await setCompleted(conn, projectId, ids, false);
	// Keep the original start time for tasks already in progress; back in progress means not awaiting testing.
	await conn
		.update(todos)
		.set({ startedAt: sql`coalesce(${todos.startedAt}, now(3))`, testingAt: null, onHoldAt: null })
		.where(inArray(todos.id, ids));
	return reopened;
}

/** Mark tasks ready for testing (or clear that); starting a done task reopens it (and its ancestors). */
async function setTesting(conn: Conn, projectId: string, ids: string[], toTest: boolean) {
	if (!toTest) {
		await conn.update(todos).set({ testingAt: null }).where(inArray(todos.id, ids));
		return [];
	}
	const reopened = await setCompleted(conn, projectId, ids, false);
	// Keep the original mark time for tasks already awaiting testing; superseded by active work.
	await conn
		.update(todos)
		.set({ testingAt: sql`coalesce(${todos.testingAt}, now(3))`, startedAt: null, onHoldAt: null })
		.where(inArray(todos.id, ids));
	return reopened;
}

/** Put tasks on hold (or take them off it); holding a done task reopens it (and its ancestors). */
async function setOnHold(conn: Conn, projectId: string, ids: string[], onHold: boolean) {
	if (!onHold) {
		await conn.update(todos).set({ onHoldAt: null }).where(inArray(todos.id, ids));
		return [];
	}
	const reopened = await setCompleted(conn, projectId, ids, false);
	// Paused work is neither in progress nor awaiting testing.
	await conn
		.update(todos)
		.set({ onHoldAt: sql`coalesce(${todos.onHoldAt}, now(3))`, startedAt: null, testingAt: null })
		.where(inArray(todos.id, ids));
	return reopened;
}

export class DependencyError extends Error {}

/**
 * Check the tasks `todoId` (in `projectId`) should depend on. Each one newly added must
 * be a live task in this project or in another project `userId` belongs to; ones it
 * already waits on are kept even if this user can't open their project. None may be
 * the task itself or (transitively, across projects) depend on it already.
 * Returns the de-duplicated ids or throws a DependencyError.
 */
export async function validateDependencies(
	projectId: string,
	todoId: string,
	ids: unknown,
	userId: string
): Promise<string[]> {
	if (!Array.isArray(ids)) throw new DependencyError('dependsOnIds must be a list of task ids');
	const wanted = [...new Set(ids.filter((x): x is string => typeof x === 'string' && !!x))];
	if (!wanted.length) return [];
	if (wanted.includes(todoId)) throw new DependencyError("A task can't depend on itself");

	const current = new Set(
		(
			await db
				.select({ id: todoDependencies.dependsOnId })
				.from(todoDependencies)
				.where(eq(todoDependencies.todoId, todoId))
		).map((r) => r.id)
	);
	const added = wanted.filter((id) => !current.has(id));
	if (added.length) {
		const found = new Map(
			(
				await db
					.select({ id: todos.id, projectId: todos.projectId })
					.from(todos)
					.where(and(inArray(todos.id, added), isNull(todos.deletedAt)))
			).map((r) => [r.id, r.projectId])
		);
		if (added.some((id) => !found.has(id))) throw new DependencyError('Dependency not found');
		const others = [...new Set(found.values())].filter((p) => p !== projectId);
		if (others.length) {
			const memberOf = new Set(
				(
					await db
						.select({ projectId: projectMembers.projectId })
						.from(projectMembers)
						.where(and(eq(projectMembers.userId, userId), inArray(projectMembers.projectId, others)))
				).map((r) => r.projectId)
			);
			if (others.some((p) => !memberOf.has(p))) throw new DependencyError('Dependency not found');
		}
	}

	// Walk what each dependency already depends on, in any project; reaching todoId would be a cycle.
	const seen = new Set<string>();
	let frontier = wanted;
	while (frontier.length) {
		if (frontier.includes(todoId)) throw new DependencyError('That would make the tasks wait on each other');
		for (const id of frontier) seen.add(id);
		const edges = await db
			.select({ id: todoDependencies.dependsOnId })
			.from(todoDependencies)
			.innerJoin(todos, eq(todos.id, todoDependencies.todoId))
			.where(and(inArray(todoDependencies.todoId, frontier), isNull(todos.deletedAt)));
		frontier = [...new Set(edges.map((e) => e.id))].filter((id) => !seen.has(id));
	}
	return wanted;
}

async function setDependencies(conn: Conn, todoId: string, dependsOnIds: string[]) {
	await conn.delete(todoDependencies).where(eq(todoDependencies.todoId, todoId));
	if (dependsOnIds.length)
		await conn.insert(todoDependencies).values(dependsOnIds.map((dependsOnId) => ({ todoId, dependsOnId })));
}

export async function createTodo(projectId: string, userId: string, input: TodoInput) {
	const id = newId();
	const parentId = input.parentId ?? null;
	const sortOrder = await siblingSortOrder(db, projectId, parentId);
	await db.insert(todos).values({
		id,
		projectId,
		parentId,
		title: input.title.trim().slice(0, 500),
		description: input.description?.trim().slice(0, MAX_DESCRIPTION_LEN) || null,
		categoryId: input.categoryId || null,
		deadline: input.deadline ?? null,
		urgency: input.urgency ?? null,
		size: input.size ?? null,
		completed: input.completed ?? false,
		completedAt: input.completed ? new Date() : null,
		sortOrder,
		createdById: userId
	});
	if (input.tagIds?.length) await setTodoTags(id, input.tagIds);
	if (input.assigneeIds?.length) await setTodoAssignees(db, id, input.assigneeIds);
	await recordCreated(db, userId, [id]);
	// A new open subtask means its ancestors aren't done any more.
	const affected =
		parentId && !input.completed
			? await tracked(db, projectId, userId, () => setCompleted(db, projectId, [parentId], false))
			: [];
	return { id, affected };
}

/** Returns the ids of other todos changed as a side effect (re-parenting). */
export async function updateTodo(
	projectId: string,
	todoId: string,
	input: Partial<TodoInput> & { inProgress?: boolean; toTest?: boolean; onHold?: boolean },
	actorId: string
): Promise<string[]> {
	return tracked(db, projectId, actorId, async () => {
		const values: Record<string, unknown> = {};
		let affected: string[] = [];
		if (input.parentId !== undefined) {
			const parentId = input.parentId || null;
			const [current] = await db
				.select({ parentId: todos.parentId, completed: todos.completed })
				.from(todos)
				.where(eq(todos.id, todoId))
				.limit(1);
			if (current && current.parentId !== parentId) {
				values.parentId = parentId;
				values.sortOrder = await siblingSortOrder(db, projectId, parentId);
				if (parentId && !current.completed)
					affected = await setCompleted(db, projectId, [parentId], false);
			}
		}
		if (input.title !== undefined) values.title = input.title.trim().slice(0, 500);
		if (input.description !== undefined)
			values.description = input.description?.trim().slice(0, MAX_DESCRIPTION_LEN) || null;
		if (input.categoryId !== undefined) values.categoryId = input.categoryId || null;
		if (input.deadline !== undefined) values.deadline = input.deadline;
		if (input.urgency !== undefined) values.urgency = input.urgency;
		if (input.size !== undefined) values.size = input.size;
		if (Object.keys(values).length) {
			await db.update(todos).set(values).where(eq(todos.id, todoId));
		}
		if (input.tagIds !== undefined) await setTodoTags(todoId, input.tagIds);
		if (input.assigneeIds !== undefined) await setTodoAssignees(db, todoId, input.assigneeIds);
		if (input.dependsOnIds !== undefined) await setDependencies(db, todoId, input.dependsOnIds);
		if (input.inProgress !== undefined)
			affected = [...affected, ...(await setInProgress(db, projectId, [todoId], input.inProgress))];
		if (input.toTest !== undefined)
			affected = [...affected, ...(await setTesting(db, projectId, [todoId], input.toTest))];
		if (input.onHold !== undefined)
			affected = [...affected, ...(await setOnHold(db, projectId, [todoId], input.onHold))];
		return affected;
	});
}

export interface BulkPatch {
	categoryId?: string | null;
	/** Replaces every task's assignees; addAssigneeIds/removeAssigneeIds adjust them instead. */
	assigneeIds?: string[];
	addAssigneeIds?: string[];
	removeAssigneeIds?: string[];
	deadline?: Date | null;
	urgency?: Urgency | null;
	size?: Size | null;
	completed?: boolean;
	/** With `completed`, close as not doing rather than done. */
	notDoing?: boolean;
	inProgress?: boolean;
	toTest?: boolean;
	onHold?: boolean;
	/** Tags are added/removed per todo rather than replaced wholesale. */
	addTagIds?: string[];
	removeTagIds?: string[];
}

/** Apply the same change to many todos; ids outside the project are ignored. */
export async function bulkUpdateTodos(
	projectId: string,
	todoIds: string[],
	patch: BulkPatch,
	actorId: string
) {
	return db.transaction((tx) =>
		tracked(tx, projectId, actorId, async () => {
			const ids = (
				await tx
					.select({ id: todos.id })
					.from(todos)
					.where(and(liveIn(projectId), inArray(todos.id, todoIds)))
			).map((r) => r.id);
			if (!ids.length) return [];
			const touched = new Set(ids);

			const values: Record<string, unknown> = {};
			if (patch.categoryId !== undefined) values.categoryId = patch.categoryId || null;
			if (patch.deadline !== undefined) values.deadline = patch.deadline;
			if (patch.urgency !== undefined) values.urgency = patch.urgency;
			if (patch.size !== undefined) values.size = patch.size;
			// Always bump updatedAt so tag-only changes register too.
			await tx
				.update(todos)
				.set({ ...values, updatedAt: new Date() })
				.where(inArray(todos.id, ids));
			if (patch.completed !== undefined) {
				for (const id of await setCompleted(tx, projectId, ids, patch.completed, patch.notDoing))
					touched.add(id);
			}
			if (patch.inProgress !== undefined) {
				for (const id of await setInProgress(tx, projectId, ids, patch.inProgress)) touched.add(id);
			}
			if (patch.toTest !== undefined) {
				for (const id of await setTesting(tx, projectId, ids, patch.toTest)) touched.add(id);
			}
			if (patch.onHold !== undefined) {
				for (const id of await setOnHold(tx, projectId, ids, patch.onHold)) touched.add(id);
			}

			if (patch.assigneeIds !== undefined) {
				await tx.delete(todoAssignees).where(inArray(todoAssignees.todoId, ids));
				await addAssignees(tx, ids, patch.assigneeIds);
			}
			await addAssignees(tx, ids, patch.addAssigneeIds ?? []);
			const unassign = [...new Set(patch.removeAssigneeIds ?? [])].filter(Boolean);
			if (unassign.length) {
				await tx
					.delete(todoAssignees)
					.where(and(inArray(todoAssignees.todoId, ids), inArray(todoAssignees.userId, unassign)));
			}

			const add = [...new Set(patch.addTagIds ?? [])].filter(Boolean);
			if (add.length) {
				await tx
					.insert(todoTags)
					.values(ids.flatMap((todoId) => add.map((tagId) => ({ todoId, tagId }))))
					// Already-tagged todos are left as-is.
					.onDuplicateKeyUpdate({ set: { tagId: sql`${todoTags.tagId}` } });
			}
			const remove = [...new Set(patch.removeTagIds ?? [])].filter(Boolean);
			if (remove.length) {
				await tx
					.delete(todoTags)
					.where(and(inArray(todoTags.todoId, ids), inArray(todoTags.tagId, remove)));
			}
			return [...touched];
		})
	);
}

/** Delete many todos and their subtasks; ids outside the project are ignored. */
export async function bulkDeleteTodos(projectId: string, todoIds: string[], actorId: string) {
	return db.transaction((tx) => deleteSubtrees(tx, projectId, todoIds, actorId));
}

/** Returns every id whose completion may have changed (subtree or ancestors). */
export async function toggleTodo(
	projectId: string,
	todoId: string,
	completed: boolean,
	notDoing: boolean,
	actorId: string
) {
	return db.transaction((tx) =>
		tracked(tx, projectId, actorId, () => setCompleted(tx, projectId, [todoId], completed, notDoing))
	);
}

/** Delete a todo and its subtasks; returns every deleted id. */
export async function deleteTodo(projectId: string, todoId: string, actorId: string) {
	return db.transaction((tx) => deleteSubtrees(tx, projectId, [todoId], actorId));
}

export class MoveError extends Error {}

/**
 * Move tasks, with all their subtasks, to another project. They land at the top of
 * the target's list in their current order (a subtask becomes top-level there; one
 * whose ancestor is also being moved just goes along with it). Categories and tags
 * are matched by name in the target, created if missing; assignees who aren't
 * members there are dropped. Dependencies, links, attachments and history go with the
 * tasks (a dependency can cross projects). Returns the moved ids (roots
 * first), or null if none of them is a live task in `fromProjectId`.
 */
export async function moveTodosToProject(
	fromProjectId: string,
	todoIds: string[],
	toProjectId: string,
	actorId: string
): Promise<string[] | null> {
	if (fromProjectId === toProjectId) throw new MoveError('The tasks are already in that project');
	return db.transaction(async (tx) => {
		const tree = await loadTree(tx, fromProjectId);
		const picked = new Set(todoIds.filter((id) => tree.has(id)));
		const roots = [...picked].filter((id) => !ancestorsOf(tree, id).some((a) => picked.has(a)));
		if (!roots.length) return null;
		const ids = subtreeLevels(tree, roots).flat();

		const rows = await tx
			.select({
				id: todos.id,
				catName: categories.name,
				catColor: categories.color
			})
			.from(todos)
			.leftJoin(categories, eq(categories.id, todos.categoryId))
			.where(inArray(todos.id, ids));
		const tagRows = await tx
			.select({ todoId: todoTags.todoId, name: tags.name, color: tags.color })
			.from(todoTags)
			.innerJoin(tags, eq(tags.id, todoTags.tagId))
			.where(inArray(todoTags.todoId, ids));
		const names = new Map(
			(
				await tx
					.select({ id: projects.id, name: projects.name })
					.from(projects)
					.where(inArray(projects.id, [fromProjectId, toProjectId]))
			).map((p) => [p.id, p.name])
		);

		const categoryIds = await ensureNamed(
			tx,
			categories,
			toProjectId,
			rows.flatMap((r) => (r.catName ? [{ name: r.catName, color: r.catColor! }] : []))
		);
		const tagIds = await ensureNamed(tx, tags, toProjectId, tagRows);
		const members = new Set(
			(
				await tx
					.select({ userId: projectMembers.userId })
					.from(projectMembers)
					.where(eq(projectMembers.projectId, toProjectId))
			).map((r) => r.userId)
		);

		// Keep the roots' relative order: the one highest in the list now stays highest.
		const order = await tx
			.select({ id: todos.id })
			.from(todos)
			.where(inArray(todos.id, roots))
			.orderBy(asc(todos.sortOrder));
		const top = await siblingSortOrder(tx, toProjectId, null);
		await tx.update(todos).set({ projectId: toProjectId }).where(inArray(todos.id, ids));
		for (const [i, r] of order.entries()) {
			await tx
				.update(todos)
				.set({ parentId: null, sortOrder: top + i })
				.where(eq(todos.id, r.id));
		}
		for (const r of rows) {
			await tx
				.update(todos)
				.set({
					categoryId: (r.catName && categoryIds.get(r.catName.toLowerCase())) || null
				})
				.where(eq(todos.id, r.id));
		}
		if (tagRows.length) {
			await tx.delete(todoTags).where(inArray(todoTags.todoId, ids));
			const links = new Map<string, { todoId: string; tagId: string }>();
			for (const t of tagRows) {
				const tagId = tagIds.get(t.name.toLowerCase());
				if (tagId) links.set(`${t.todoId}:${tagId}`, { todoId: t.todoId, tagId });
			}
			if (links.size) await tx.insert(todoTags).values([...links.values()]);
		}
		const assigned = await tx
			.select({ userId: todoAssignees.userId })
			.from(todoAssignees)
			.where(inArray(todoAssignees.todoId, ids));
		const outsiders = [...new Set(assigned.map((a) => a.userId))].filter((u) => !members.has(u));
		if (outsiders.length)
			await tx
				.delete(todoAssignees)
				.where(and(inArray(todoAssignees.todoId, ids), inArray(todoAssignees.userId, outsiders)));

		await recordEvents(
			tx,
			actorId,
			roots.map((todoId) => ({
				todoId,
				field: 'project' as const,
				from: names.get(fromProjectId) ?? null,
				to: names.get(toProjectId) ?? null
			}))
		);
		return ids;
	});
}

/** Verify a live todo belongs to a project (authorization guard for mutations). */
export async function todoBelongsToProject(todoId: string, projectId: string): Promise<boolean> {
	const [row] = await db
		.select({ id: todos.id })
		.from(todos)
		.where(and(eq(todos.id, todoId), liveIn(projectId)))
		.limit(1);
	return !!row;
}

// ─── Deleted tasks ──────────────────────────────────────────────────────────
export interface DeletedTodo {
	id: string;
	title: string;
	completed: boolean;
	deletedAt: Date;
	deletedBy: { id: string; name: string } | null;
	/** Subtasks deleted along with it, which come back with it. */
	subtasks: number;
}

interface TreeRow {
	id: string;
	parentId: string | null;
	title: string;
	completed: boolean;
	deletedAt: Date | null;
}

/** Every todo in the project, deleted or not. */
async function loadAll(conn: Conn, projectId: string): Promise<Map<string, TreeRow>> {
	const rows = await conn
		.select({
			id: todos.id,
			parentId: todos.parentId,
			title: todos.title,
			completed: todos.completed,
			deletedAt: todos.deletedAt
		})
		.from(todos)
		.where(eq(todos.projectId, projectId));
	return new Map(rows.map((r) => [r.id, r]));
}

const sameStamp = (a: Date | null, b: Date | null) => !!a && !!b && a.getTime() === b.getTime();

/** A deleted task plus the descendants deleted along with it (same stamp), parents first. */
function deletedBatch(rows: Map<string, TreeRow>, id: string): string[] {
	const root = rows.get(id);
	if (!root?.deletedAt) return [];
	const kids = childrenIndex(new Map([...rows].map(([k, r]) => [k, r.parentId])));
	const out: string[] = [];
	const seen = new Set<string>();
	let level = [id];
	while (level.length) {
		for (const k of level) seen.add(k);
		out.push(...level);
		level = level
			.flatMap((k) => kids.get(k) ?? [])
			.filter((k) => !seen.has(k) && sameStamp(rows.get(k)!.deletedAt, root.deletedAt));
	}
	return out;
}

/**
 * Deleted tasks that can be restored, newest first. Subtasks deleted with their
 * parent are folded into it rather than listed separately.
 */
export async function listDeletedTodos(projectId: string): Promise<DeletedTodo[]> {
	const rows = await loadAll(db, projectId);
	const deleted = await db
		.select({
			id: todos.id,
			parentId: todos.parentId,
			title: todos.title,
			completed: todos.completed,
			deletedAt: todos.deletedAt,
			byId: user.id,
			byName: user.name
		})
		.from(todos)
		.leftJoin(user, eq(user.id, todos.deletedById))
		.where(and(eq(todos.projectId, projectId), sql`${todos.deletedAt} is not null`))
		.orderBy(desc(todos.deletedAt));
	return deleted
		.filter((r) => {
			const parent = r.parentId ? rows.get(r.parentId) : undefined;
			return !sameStamp(parent?.deletedAt ?? null, r.deletedAt);
		})
		.map((r) => ({
			id: r.id,
			title: r.title,
			completed: r.completed,
			deletedAt: r.deletedAt!,
			deletedBy: r.byId ? { id: r.byId, name: r.byName! } : null,
			subtasks: deletedBatch(rows, r.id).length - 1
		}));
}

/**
 * Bring back a deleted task and the subtasks deleted with it. If its parent is
 * still deleted it returns at the top level; restoring an open task under a
 * done parent reopens the parent. Returns null if the task isn't deleted.
 */
export async function restoreTodo(projectId: string, todoId: string, actorId: string) {
	return db.transaction(async (tx) => {
		const rows = await loadAll(tx, projectId);
		const restored = deletedBatch(rows, todoId);
		if (!restored.length) return null;
		const root = rows.get(todoId)!;
		const parent = root.parentId ? rows.get(root.parentId) : undefined;

		await tx
			.update(todos)
			.set({ deletedAt: null, deletedById: null })
			.where(inArray(todos.id, restored));
		await recordEvents(
			tx,
			actorId,
			restored.map((id) => ({ todoId: id, field: 'restored' }))
		);

		let affected: string[] = [];
		if (parent?.deletedAt) {
			await tx
				.update(todos)
				.set({ parentId: null, sortOrder: await siblingSortOrder(tx, projectId, null) })
				.where(eq(todos.id, todoId));
			await recordEvents(tx, actorId, [{ todoId, field: 'parent', from: parent.title }]);
		} else if (parent && !root.completed) {
			affected = await tracked(tx, projectId, actorId, () =>
				setCompleted(tx, projectId, [parent.id], false)
			);
		}
		return { restored, affected };
	});
}

/** Permanently remove a deleted task and its subtasks; returns the ids, or null if it isn't deleted. */
export async function purgeTodo(projectId: string, todoId: string) {
	return db.transaction(async (tx) => {
		const rows = await loadAll(tx, projectId);
		if (!rows.get(todoId)?.deletedAt) return null;
		const levels = subtreeLevels(new Map([...rows].map(([k, r]) => [k, r.parentId])), [todoId]);
		// Deepest first, so the FK cascade never has to recurse (InnoDB stops at 15).
		for (const level of [...levels].reverse()) {
			await tx.delete(todos).where(inArray(todos.id, level));
		}
		return levels.flat();
	});
}

export async function setTodoTags(todoId: string, tagIds: string[]) {
	await db.delete(todoTags).where(eq(todoTags.todoId, todoId));
	const unique = [...new Set(tagIds)].filter(Boolean);
	if (unique.length) {
		await db.insert(todoTags).values(unique.map((tagId) => ({ todoId, tagId })));
	}
}

/** Replace a task's assignees. */
async function setTodoAssignees(conn: Conn, todoId: string, userIds: string[]) {
	await conn.delete(todoAssignees).where(eq(todoAssignees.todoId, todoId));
	await addAssignees(conn, [todoId], userIds);
}

/** Assign each user to each task, leaving existing assignments as they are. */
async function addAssignees(conn: Conn, todoIds: string[], userIds: string[]) {
	const unique = [...new Set(userIds)].filter(Boolean);
	if (!todoIds.length || !unique.length) return;
	await conn
		.insert(todoAssignees)
		.values(todoIds.flatMap((todoId) => unique.map((userId) => ({ todoId, userId }))))
		.onDuplicateKeyUpdate({ set: { userId: sql`${todoAssignees.userId}` } });
}

/** Find-or-create tags/categories by name; returns lowercased name → id. */
async function ensureNamed(
	tx: Tx,
	table: typeof tags | typeof categories,
	projectId: string,
	wanted: ImportRef[]
): Promise<Map<string, string>> {
	const byName = new Map<string, ImportRef>();
	for (const r of wanted) if (!byName.has(r.name.toLowerCase())) byName.set(r.name.toLowerCase(), r);
	if (!byName.size) return new Map();

	const load = async () =>
		new Map(
			(await tx.select({ id: table.id, name: table.name }).from(table).where(eq(table.projectId, projectId))).map(
				(r) => [r.name.toLowerCase(), r.id]
			)
		);
	const existing = await load();
	const missing = [...byName.entries()].filter(([k]) => !existing.has(k)).map(([, r]) => r);
	if (!missing.length) return existing;
	await tx
		.insert(table)
		.values(missing.map((r) => ({ id: newId(), projectId, name: r.name, color: r.color })))
		// Keep existing rows (and their colours) on a collation-level name clash.
		.onDuplicateKeyUpdate({ set: { name: sql`${table.name}` } });
	return load();
}

/**
 * Bulk import of parsed items (checklist lines or a JSON export). Items keep
 * their given order at the top of the list; tags and categories are matched
 * by name (created if missing) and assignees kept only if they're members.
 */
/** Values applied to every imported task that doesn't set its own (tags are added to its own). */
export interface ImportDefaults {
	categoryId: string | null;
	/** Used only for items that name no assignees of their own. */
	assigneeIds: string[];
	deadline: Date | null;
	urgency: Urgency | null;
	size: Size | null;
	tagIds: string[];
}

export async function importTodos(
	projectId: string,
	userId: string,
	items: ImportItem[],
	defaults: ImportDefaults | null = null
) {
	// Drop blank items, re-pointing parent indexes at the surviving positions.
	const kept = new Map<number, number>();
	items.forEach((i, idx) => {
		if (i.title.trim()) kept.set(idx, kept.size);
	});
	items = items
		.filter((i) => i.title.trim())
		.map((i) => ({ ...i, parentIndex: kept.get(i.parentIndex ?? -1) ?? null }));
	if (!items.length) return 0;

	return db.transaction(async (tx) => {
		const categoryIds = await ensureNamed(
			tx,
			categories,
			projectId,
			items.flatMap((i) => (i.category ? [i.category] : []))
		);
		const tagIds = await ensureNamed(
			tx,
			tags,
			projectId,
			items.flatMap((i) => i.tags ?? [])
		);
		const memberIds = new Set(
			(
				await tx
					.select({ userId: projectMembers.userId })
					.from(projectMembers)
					.where(eq(projectMembers.projectId, projectId))
			).map((r) => r.userId)
		);

		const base = await siblingSortOrder(tx, projectId, null);
		const now = new Date();
		const ids = items.map(() => newId());

		const links: { todoId: string; tagId: string }[] = [];
		const assigned: { todoId: string; userId: string }[] = [];
		const rows = items.map((i, idx) => {
			const id = ids[idx];
			const own = [...new Set(i.assigneeIds ?? [])].filter((u) => memberIds.has(u));
			for (const userId of own.length ? own : (defaults?.assigneeIds ?? []))
				assigned.push({ todoId: id, userId });
			const itemTagIds = new Set([
				...(i.tags ?? []).map((t) => tagIds.get(t.name.toLowerCase())),
				...(defaults?.tagIds ?? [])
			]);
			for (const tagId of itemTagIds) if (tagId) links.push({ todoId: id, tagId });
			return {
				id,
				projectId,
				parentId: i.parentIndex != null ? (ids[i.parentIndex] ?? null) : null,
				title: i.title.trim().slice(0, 500),
				description: i.description?.trim().slice(0, MAX_DESCRIPTION_LEN) || null,
				completed: i.completed,
				completedAt: i.completed ? (i.completedAt ?? now) : null,
				deadline: i.deadline ?? defaults?.deadline ?? null,
				urgency: i.urgency ?? defaults?.urgency ?? null,
				size: i.size ?? defaults?.size ?? null,
				categoryId:
					(i.category && categoryIds.get(i.category.name.toLowerCase())) || defaults?.categoryId || null,
				// Larger sortOrder floats to the top, so the first item gets the highest.
				sortOrder: base + items.length - 1 - idx,
				createdById: userId
			};
		});
		// Parents must exist before their children for the FK check.
		await tx.insert(todos).values(parentsFirst(rows));
		if (links.length) await tx.insert(todoTags).values(links);
		if (assigned.length) await tx.insert(todoAssignees).values(assigned);
		await recordCreated(tx, userId, ids);
		return rows.length;
	});
}

export interface BulkCreateItem extends Omit<TodoInput, 'completed'> {
	/** Index of an earlier item in the same batch to nest this under (instead of `parentId`). */
	parentIndex?: number | null;
}

/** A bad reference in a bulk create; the whole batch is rejected. */
export class BulkCreateError extends Error {}

/**
 * Create many tasks in one transaction, all or nothing. Unlike single creates,
 * unknown category/assignee/tag/parent references reject the batch rather than
 * being silently dropped. Top-level items land at the top of the list in the
 * given order; subtasks are appended to their parent in the given order.
 * Returns the new ids (in input order) and any existing ancestors reopened.
 */
export async function bulkCreateTodos(projectId: string, userId: string, items: BulkCreateItem[]) {
	items.forEach((i, idx) => {
		if (!i.title.trim()) throw new BulkCreateError(`Item ${idx}: a title is required`);
		if (i.parentIndex != null && i.parentId)
			throw new BulkCreateError(`Item ${idx}: give parentId or parentIndex, not both`);
		if (i.parentIndex != null && !(Number.isInteger(i.parentIndex) && i.parentIndex >= 0 && i.parentIndex < idx))
			throw new BulkCreateError(`Item ${idx}: parentIndex must refer to an earlier item`);
	});

	return db.transaction(async (tx) => {
		const want = <T>(xs: (T | null | undefined)[]) => [...new Set(xs.filter((x): x is T => !!x))];
		const known = async (ids: string[], load: (ids: string[]) => Promise<{ id: string }[]>) =>
			ids.length ? new Set((await load(ids)).map((r) => r.id)) : new Set<string>();

		const categoryIds = want(items.map((i) => i.categoryId));
		const okCategories = await known(categoryIds, (ids) =>
			tx.select({ id: categories.id }).from(categories)
				.where(and(eq(categories.projectId, projectId), inArray(categories.id, ids)))
		);
		const tagIds = want(items.flatMap((i) => i.tagIds ?? []));
		const okTags = await known(tagIds, (ids) =>
			tx.select({ id: tags.id }).from(tags).where(and(eq(tags.projectId, projectId), inArray(tags.id, ids)))
		);
		const assigneeIds = want(items.flatMap((i) => i.assigneeIds ?? []));
		const okAssignees = await known(assigneeIds, (ids) =>
			tx.select({ id: projectMembers.userId }).from(projectMembers)
				.where(and(eq(projectMembers.projectId, projectId), inArray(projectMembers.userId, ids)))
		);
		const tree = await loadTree(tx, projectId);
		items.forEach((i, idx) => {
			if (i.categoryId && !okCategories.has(i.categoryId))
				throw new BulkCreateError(`Item ${idx}: unknown category`);
			if (i.assigneeIds?.some((u) => !okAssignees.has(u)))
				throw new BulkCreateError(`Item ${idx}: assignee is not a member`);
			const badTag = i.tagIds?.find((t) => !okTags.has(t));
			if (badTag) throw new BulkCreateError(`Item ${idx}: unknown tag ${badTag}`);
			if (i.parentId && !tree.has(i.parentId)) throw new BulkCreateError(`Item ${idx}: parent task not found`);
		});

		const ids = items.map(() => newId());
		const parentOf = (i: BulkCreateItem) =>
			i.parentIndex != null ? ids[i.parentIndex] : (i.parentId ?? null);

		// Siblings created together keep their given order within each parent.
		const groups = new Map<string | null, number[]>();
		items.forEach((i, idx) => {
			const key = parentOf(i);
			groups.set(key, [...(groups.get(key) ?? []), idx]);
		});
		const sortOrders: number[] = [];
		for (const [parentId, members] of groups) {
			if (!parentId) {
				// Larger sortOrder floats to the top, so the first item gets the highest.
				const base = await siblingSortOrder(tx, projectId, null);
				members.forEach((idx, k) => (sortOrders[idx] = base + members.length - 1 - k));
			} else {
				// Subtasks: smaller sortOrder sorts later, so each goes after the previous.
				const base = tree.has(parentId) ? await siblingSortOrder(tx, projectId, parentId) : 0;
				members.forEach((idx, k) => (sortOrders[idx] = base - k));
			}
		}

		// parentIndex only points backwards, so input order is already parents-first.
		await tx.insert(todos).values(
			items.map((i, idx) => ({
				id: ids[idx],
				projectId,
				parentId: parentOf(i),
				title: i.title.trim().slice(0, 500),
				description: i.description?.trim().slice(0, MAX_DESCRIPTION_LEN) || null,
				categoryId: i.categoryId || null,
				deadline: i.deadline ?? null,
				urgency: i.urgency ?? null,
				size: i.size ?? null,
				sortOrder: sortOrders[idx],
				createdById: userId
			}))
		);
		const links = items.flatMap((i, idx) =>
			[...new Set(i.tagIds ?? [])].map((tagId) => ({ todoId: ids[idx], tagId }))
		);
		if (links.length) await tx.insert(todoTags).values(links);
		const assigned = items.flatMap((i, idx) =>
			[...new Set(i.assigneeIds ?? [])].map((userId) => ({ todoId: ids[idx], userId }))
		);
		if (assigned.length) await tx.insert(todoAssignees).values(assigned);
		await recordCreated(tx, userId, ids);

		// New open subtasks mean their existing ancestors aren't done any more.
		const existingParents = want(items.map((i) => (i.parentIndex == null ? i.parentId : null)));
		const affected = existingParents.length
			? await tracked(tx, projectId, userId, () => setCompleted(tx, projectId, existingParents, false))
			: [];
		return { ids, affected };
	});
}

/** Order rows so every parent precedes its children; cyclic links are dropped. */
function parentsFirst<T extends { id: string; parentId: string | null }>(rows: T[]): T[] {
	const byId = new Map(rows.map((r) => [r.id, r]));
	const depth = new Map<string, number>();
	const depthOf = (r: T, path: Set<string>): number => {
		const known = depth.get(r.id);
		if (known !== undefined) return known;
		const parent = r.parentId ? byId.get(r.parentId) : undefined;
		if (!parent || path.has(parent.id)) {
			r.parentId = null;
			depth.set(r.id, 0);
			return 0;
		}
		path.add(r.id);
		const d = depthOf(parent, path) + 1;
		depth.set(r.id, d);
		return d;
	};
	for (const r of rows) depthOf(r, new Set());
	return [...rows].sort((a, b) => depth.get(a.id)! - depth.get(b.id)!);
}

export async function reorderTodos(projectId: string, orderedIds: string[]) {
	// Highest sortOrder = top of list.
	const n = orderedIds.length;
	await Promise.all(
		orderedIds.map((todoId, i) =>
			db
				.update(todos)
				.set({ sortOrder: n - i })
				.where(and(eq(todos.id, todoId), liveIn(projectId)))
		)
	);
}

// ─── Tags & categories ──────────────────────────────────────────────────────
/** True when a MySQL error is a unique-index violation (e.g. a duplicate tag/category name). */
function isDuplicateKeyError(e: unknown): boolean {
	return !!e && typeof e === 'object' && (e as { code?: string }).code === 'ER_DUP_ENTRY';
}

export async function listTags(projectId: string) {
	return db
		.select({
			id: tags.id,
			projectId: tags.projectId,
			name: tags.name,
			color: tags.color,
			createdAt: tags.createdAt,
			usageCount: sql<number>`count(${todoTags.todoId})`.mapWith(Number)
		})
		.from(tags)
		.leftJoin(todoTags, eq(todoTags.tagId, tags.id))
		.where(eq(tags.projectId, projectId))
		.groupBy(tags.id)
		.orderBy(asc(tags.name));
}

export async function createTag(projectId: string, name: string, color: string) {
	const id = newId();
	await db
		.insert(tags)
		.values({ id, projectId, name: name.trim().slice(0, 60), color })
		.onDuplicateKeyUpdate({ set: { color } });
	const [row] = await db
		.select()
		.from(tags)
		.where(and(eq(tags.projectId, projectId), eq(tags.name, name.trim().slice(0, 60))))
		.limit(1);
	return row;
}

/** Returns `null` if the tag doesn't exist, or `'duplicate'` if the new name collides. */
export async function updateTag(
	projectId: string,
	tagId: string,
	patch: { name?: string; color?: string }
): Promise<ReturnType<typeof createTag> | null | 'duplicate'> {
	const set: { name?: string; color?: string } = {};
	if (patch.name !== undefined) set.name = patch.name.trim().slice(0, 60);
	if (patch.color !== undefined) set.color = patch.color;
	if (!Object.keys(set).length) return null;
	try {
		await db.update(tags).set(set).where(and(eq(tags.id, tagId), eq(tags.projectId, projectId)));
	} catch (e) {
		if (isDuplicateKeyError(e)) return 'duplicate';
		throw e;
	}
	const [row] = await db.select().from(tags).where(eq(tags.id, tagId)).limit(1);
	return row ?? null;
}

export async function deleteTag(projectId: string, tagId: string) {
	await db.delete(tags).where(and(eq(tags.id, tagId), eq(tags.projectId, projectId)));
}

export async function listCategories(projectId: string) {
	return db
		.select({
			id: categories.id,
			projectId: categories.projectId,
			name: categories.name,
			color: categories.color,
			createdAt: categories.createdAt,
			usageCount: sql<number>`count(${todos.id})`.mapWith(Number)
		})
		.from(categories)
		.leftJoin(todos, and(eq(todos.categoryId, categories.id), isNull(todos.deletedAt)))
		.where(eq(categories.projectId, projectId))
		.groupBy(categories.id)
		.orderBy(asc(categories.name));
}

export async function createCategory(projectId: string, name: string, color: string) {
	const id = newId();
	await db
		.insert(categories)
		.values({ id, projectId, name: name.trim().slice(0, 80), color })
		.onDuplicateKeyUpdate({ set: { color } });
	const [row] = await db
		.select()
		.from(categories)
		.where(and(eq(categories.projectId, projectId), eq(categories.name, name.trim().slice(0, 80))))
		.limit(1);
	return row;
}

/** Returns `null` if the category doesn't exist, or `'duplicate'` if the new name collides. */
export async function updateCategory(
	projectId: string,
	categoryId: string,
	patch: { name?: string; color?: string }
): Promise<ReturnType<typeof createCategory> | null | 'duplicate'> {
	const set: { name?: string; color?: string } = {};
	if (patch.name !== undefined) set.name = patch.name.trim().slice(0, 80);
	if (patch.color !== undefined) set.color = patch.color;
	if (!Object.keys(set).length) return null;
	try {
		await db
			.update(categories)
			.set(set)
			.where(and(eq(categories.id, categoryId), eq(categories.projectId, projectId)));
	} catch (e) {
		if (isDuplicateKeyError(e)) return 'duplicate';
		throw e;
	}
	const [row] = await db.select().from(categories).where(eq(categories.id, categoryId)).limit(1);
	return row ?? null;
}

export async function deleteCategory(projectId: string, categoryId: string) {
	await db.delete(categories).where(and(eq(categories.id, categoryId), eq(categories.projectId, projectId)));
}

// ─── Saved views (personal to each member) ─────────────────────────────────
/** This project's own saved views, plus the user's global views from any project. */
export async function listSavedViews(projectId: string, userId: string) {
	return db
		.select()
		.from(savedViews)
		.where(
			and(eq(savedViews.userId, userId), or(eq(savedViews.projectId, projectId), eq(savedViews.global, true)))
		)
		.orderBy(asc(savedViews.sortOrder), asc(savedViews.name));
}

export async function createSavedView(
	projectId: string,
	userId: string,
	name: string,
	config: string,
	global = false
) {
	const id = newId();
	try {
		await db.insert(savedViews).values({ id, projectId, userId, name: name.trim().slice(0, 80), config, global });
	} catch (e) {
		if (isDuplicateKeyError(e)) return 'duplicate' as const;
		throw e;
	}
	const [row] = await db.select().from(savedViews).where(eq(savedViews.id, id)).limit(1);
	return row;
}

/** Returns `null` if the view doesn't exist (or isn't this user's), or `'duplicate'` if the new name collides.
 *  Ownership only needs the user to match: a global view is managed from any project, not just its home one. */
export async function updateSavedView(
	userId: string,
	viewId: string,
	patch: { name?: string; config?: string; global?: boolean }
) {
	const set: { name?: string; config?: string; global?: boolean } = {};
	if (patch.name !== undefined) set.name = patch.name.trim().slice(0, 80);
	if (patch.config !== undefined) set.config = patch.config;
	if (patch.global !== undefined) set.global = patch.global;
	if (!Object.keys(set).length) return null;
	const own = and(eq(savedViews.id, viewId), eq(savedViews.userId, userId));
	try {
		await db.update(savedViews).set(set).where(own);
	} catch (e) {
		if (isDuplicateKeyError(e)) return 'duplicate';
		throw e;
	}
	const [row] = await db.select().from(savedViews).where(own).limit(1);
	return row ?? null;
}

export async function deleteSavedView(userId: string, viewId: string) {
	await db.delete(savedViews).where(and(eq(savedViews.id, viewId), eq(savedViews.userId, userId)));
}

// ─── Attachments ────────────────────────────────────────────────────────────
export async function addAttachment(
	todoId: string,
	data: { id: string; key: string; name: string | null; mime: string | null; size: number | null },
	actorId: string
): Promise<AttachmentRef & { todoId: string }> {
	await db.insert(attachments).values({
		id: data.id,
		todoId,
		key: data.key,
		name: data.name,
		mime: data.mime,
		size: data.size
	});
	await recordEvents(db, actorId, [{ todoId, field: 'image', to: data.name ?? 'image' }]);
	return { id: data.id, todoId, name: data.name, mime: data.mime, size: data.size, url: '' };
}

/** Fetch an attachment, verifying it belongs to the given project. */
export async function getAttachment(projectId: string, attachmentId: string) {
	const [row] = await db
		.select({
			id: attachments.id,
			todoId: attachments.todoId,
			key: attachments.key,
			mime: attachments.mime,
			name: attachments.name
		})
		.from(attachments)
		.innerJoin(todos, eq(todos.id, attachments.todoId))
		.where(and(eq(attachments.id, attachmentId), liveIn(projectId)))
		.limit(1);
	return row ?? null;
}

export async function deleteAttachmentRow(
	att: { id: string; todoId: string; name: string | null },
	actorId: string
) {
	await db.delete(attachments).where(eq(attachments.id, att.id));
	await recordEvents(db, actorId, [{ todoId: att.todoId, field: 'image', from: att.name ?? 'image' }]);
}

// ─── Links ──────────────────────────────────────────────────────────────────
/** A lightweight, cross-project todo reference, for the "link a task" picker. */
export interface TodoRef {
	id: string;
	title: string;
	completed: boolean;
	projectId: string;
	projectSlug: string;
	projectName: string;
}

/** Every live task in the given projects, for picking a cross-project link target. */
export async function searchTodosInProjects(projectIds: string[]): Promise<TodoRef[]> {
	if (!projectIds.length) return [];
	const rows = await db
		.select({
			id: todos.id,
			title: todos.title,
			completed: todos.completed,
			projectId: projects.id,
			projectSlug: projects.slug,
			projectName: projects.name
		})
		.from(todos)
		.innerJoin(projects, eq(projects.id, todos.projectId))
		.where(and(inArray(todos.projectId, projectIds), isNull(todos.deletedAt)))
		.orderBy(desc(todos.createdAt));
	return rows;
}

export function normalizeUrl(raw: string): string | null {
	const trimmed = raw.trim();
	if (!trimmed) return null;
	const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
	try {
		return new URL(withScheme).href;
	} catch {
		return null;
	}
}

export async function addUrlLink(
	todoId: string,
	data: { url: string; title: string | null },
	actorId: string
): Promise<TodoLink> {
	const id = newId();
	await db.insert(todoLinks).values({ id, todoId, kind: 'url', url: data.url, title: data.title });
	await recordEvents(db, actorId, [{ todoId, field: 'link', to: data.title || data.url }]);
	return { id, kind: 'url', url: data.url, title: data.title, linkedTodo: null };
}

/** `linkedTodoId` must already be checked to belong to `linkedProjectId` (a project the actor can view). */
export async function addTaskLink(
	todoId: string,
	linkedTodoId: string,
	actorId: string
): Promise<TodoLink | null> {
	const [target] = await db
		.select({
			id: todos.id,
			title: todos.title,
			completed: todos.completed,
			deletedAt: todos.deletedAt,
			projectId: projects.id,
			projectSlug: projects.slug,
			projectName: projects.name
		})
		.from(todos)
		.innerJoin(projects, eq(projects.id, todos.projectId))
		.where(eq(todos.id, linkedTodoId))
		.limit(1);
	if (!target) return null;

	const id = newId();
	await db.insert(todoLinks).values({ id, todoId, kind: 'task', linkedTodoId });
	await recordEvents(db, actorId, [{ todoId, field: 'link', to: target.title }]);
	return { id, kind: 'task', url: null, title: null, linkedTodo: target };
}

export async function updateUrlLink(
	link: { id: string; todoId: string; url: string | null; title: string | null },
	data: { url: string; title: string | null },
	actorId: string
): Promise<void> {
	await db.update(todoLinks).set({ url: data.url, title: data.title }).where(eq(todoLinks.id, link.id));
	await recordEvents(db, actorId, [
		{ todoId: link.todoId, field: 'link', from: link.title || link.url, to: data.title || data.url }
	]);
}

/** Fetch a link, verifying it belongs to the given project. */
export async function getLink(projectId: string, linkId: string) {
	const linkedTodo = alias(todos, 'linked_todo');
	const [row] = await db
		.select({
			id: todoLinks.id,
			todoId: todoLinks.todoId,
			kind: todoLinks.kind,
			url: todoLinks.url,
			title: todoLinks.title,
			linkedTitle: linkedTodo.title
		})
		.from(todoLinks)
		.innerJoin(todos, eq(todos.id, todoLinks.todoId))
		.leftJoin(linkedTodo, eq(linkedTodo.id, todoLinks.linkedTodoId))
		.where(and(eq(todoLinks.id, linkId), liveIn(projectId)))
		.limit(1);
	return row ?? null;
}

export async function deleteLink(
	link: {
		id: string;
		todoId: string;
		kind: LinkKind;
		url: string | null;
		title: string | null;
		linkedTitle: string | null;
	},
	actorId: string
) {
	await db.delete(todoLinks).where(eq(todoLinks.id, link.id));
	await recordEvents(db, actorId, [
		{ todoId: link.todoId, field: 'link', from: link.title || link.linkedTitle || link.url || 'link' }
	]);
}
