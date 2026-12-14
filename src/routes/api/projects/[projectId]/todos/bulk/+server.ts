import { json, error } from '@sveltejs/kit';
import { requireMember } from '#lib/server/guard';
import {
	bulkCreateTodos,
	bulkUpdateTodos,
	bulkDeleteTodos,
	listTodos,
	readAssigneeIds,
	validateRefs,
	BulkCreateError,
	type BulkCreateItem
} from '#lib/server/todos';
import { publish } from '#lib/server/realtime';
import { URGENCIES, SIZES, type Urgency, type Size } from '#lib/server/db/app.schema';
import type { RequestHandler } from './$types';

function asEnum<T extends string>(v: unknown, allowed: readonly T[]): T | null {
	return typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : null;
}
function asDate(v: unknown): Date | null {
	if (!v) return null;
	const d = new Date(v as string);
	return isNaN(d.getTime()) ? null : d;
}
function asIds(v: unknown): string[] {
	return Array.isArray(v) ? v.map(String) : [];
}

const MAX_BULK_CREATE = 100;

/** Create many tasks atomically; body `{ todos: [{ title, ..., parentId?, parentIndex? }] }`. */
export const POST: RequestHandler = async ({ params, request, locals }) => {
	const { userId } = await requireMember(locals, params.projectId, { edit: true });

	const body = await request.json().catch(() => null);
	const input = body?.todos;
	if (!Array.isArray(input) || !input.length) throw error(400, 'todos array required');
	if (input.length > MAX_BULK_CREATE) throw error(400, `At most ${MAX_BULK_CREATE} todos per request`);

	const items: BulkCreateItem[] = input.map((t: Record<string, unknown> | null) => ({
		title: String(t?.title ?? ''),
		description: typeof t?.description === 'string' ? t.description : null,
		parentId: typeof t?.parentId === 'string' ? t.parentId : null,
		parentIndex: typeof t?.parentIndex === 'number' ? t.parentIndex : null,
		categoryId: typeof t?.categoryId === 'string' ? t.categoryId : null,
		assigneeIds: t ? (readAssigneeIds(t) ?? []) : [],
		deadline: asDate(t?.deadline),
		urgency: asEnum<Urgency>(t?.urgency, URGENCIES),
		size: asEnum<Size>(t?.size, SIZES),
		tagIds: asIds(t?.tagIds)
	}));

	let result: Awaited<ReturnType<typeof bulkCreateTodos>>;
	try {
		result = await bulkCreateTodos(params.projectId, userId, items);
	} catch (e) {
		if (e instanceof BulkCreateError) throw error(400, e.message);
		throw e;
	}

	const all = await listTodos(params.projectId);
	const byId = new Map(all.map((t) => [t.id, t]));
	const created = result.ids.map((id) => byId.get(id)).filter((t) => !!t);
	const reopened = result.affected.map((id) => byId.get(id)).filter((t) => !!t);
	const origin = request.headers.get('x-client-id') ?? undefined;
	for (const todo of created) publish(params.projectId, { type: 'todo.created', origin, payload: todo });
	if (reopened.length) publish(params.projectId, { type: 'todos.updated', origin, payload: reopened });
	return json({ todos: created, reopened }, { status: 201 });
};

export const PATCH: RequestHandler = async ({ params, request, locals }) => {
	const { userId } = await requireMember(locals, params.projectId, { edit: true });

	const body = await request.json().catch(() => null);
	const ids = asIds(body?.ids);
	const patch = body?.patch;
	if (!ids.length) throw error(400, 'ids array required');
	if (!patch || typeof patch !== 'object') throw error(400, 'patch required');

	const addTagIds = asIds(patch.addTagIds);
	const removeTagIds = asIds(patch.removeTagIds);
	const assigneeIds = readAssigneeIds(patch);
	const addAssigneeIds = asIds(patch.addAssigneeIds);
	const removeAssigneeIds = asIds(patch.removeAssigneeIds);
	const wantedAssignees = [...new Set([...(assigneeIds ?? []), ...addAssigneeIds, ...removeAssigneeIds])];
	const refs = await validateRefs(params.projectId, {
		categoryId: patch.categoryId ?? null,
		assigneeIds: wantedAssignees,
		tagIds: [...addTagIds, ...removeTagIds]
	});
	// Unlike single edits, a bad ref here would wipe the field across every
	// selected task, so reject instead of silently clearing.
	if (patch.categoryId && !refs.categoryId) throw error(400, 'Unknown category');
	if (refs.assigneeIds.length < wantedAssignees.length) throw error(400, 'Assignee is not a member');
	const validTags = new Set(refs.tagIds);

	const updated = await bulkUpdateTodos(params.projectId, ids, {
		...('categoryId' in patch ? { categoryId: refs.categoryId } : {}),
		...(assigneeIds !== undefined ? { assigneeIds } : {}),
		...(addAssigneeIds.length ? { addAssigneeIds } : {}),
		...(removeAssigneeIds.length ? { removeAssigneeIds } : {}),
		...('deadline' in patch ? { deadline: asDate(patch.deadline) } : {}),
		...('urgency' in patch ? { urgency: asEnum<Urgency>(patch.urgency, URGENCIES) } : {}),
		...('size' in patch ? { size: asEnum<Size>(patch.size, SIZES) } : {}),
		...('completed' in patch ? { completed: !!patch.completed, notDoing: !!patch.notDoing } : {}),
		...('inProgress' in patch ? { inProgress: !!patch.inProgress } : {}),
		...('toTest' in patch ? { toTest: !!patch.toTest } : {}),
		...('onHold' in patch ? { onHold: !!patch.onHold } : {}),
		addTagIds: addTagIds.filter((id) => validTags.has(id)),
		removeTagIds: removeTagIds.filter((id) => validTags.has(id))
	}, userId);

	const touched = new Set(updated);
	const todos = (await listTodos(params.projectId)).filter((t) => touched.has(t.id));
	publish(params.projectId, {
		type: 'todos.updated',
		origin: request.headers.get('x-client-id') ?? undefined,
		payload: todos
	});
	return json({ todos });
};

export const DELETE: RequestHandler = async ({ params, request, locals }) => {
	const { userId } = await requireMember(locals, params.projectId, { edit: true });

	const body = await request.json().catch(() => null);
	const ids = asIds(body?.ids);
	if (!ids.length) throw error(400, 'ids array required');

	const deleted = await bulkDeleteTodos(params.projectId, ids, userId);
	publish(params.projectId, {
		type: 'todos.deleted',
		origin: request.headers.get('x-client-id') ?? undefined,
		payload: { ids: deleted }
	});
	return json({ ids: deleted });
};
