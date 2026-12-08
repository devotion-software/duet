import { json, error } from '@sveltejs/kit';
import { requireMember } from '#lib/server/guard';
import { listTodos } from '#lib/server/todos';
import { deleteUpdate, editUpdate, getUpdate, listUpdates } from '#lib/server/updates';
import { deleteObject } from '#lib/server/storage';
import { publish } from '#lib/server/realtime';
import type { RequestHandler } from './$types';

async function broadcast(projectId: string, todoId: string, origin: string | undefined) {
	const todo = (await listTodos(projectId)).find((t) => t.id === todoId);
	publish(projectId, { type: 'todo.updated', origin, payload: todo });
	return todo;
}

/** Edit an update's text; only its author can. */
export const PATCH: RequestHandler = async ({ params, request, locals }) => {
	const { userId } = await requireMember(locals, params.projectId, { edit: true });
	const update = await getUpdate(params.projectId, params.updateId);
	if (!update) throw error(404, 'Update not found');
	if (update.authorId !== userId) throw error(403, 'Only the author can edit an update');
	const data = await request.json().catch(() => null);
	if (typeof data?.body !== 'string') throw error(400, 'body required');

	await editUpdate(update, data.body);
	const todo = await broadcast(params.projectId, update.todoId, request.headers.get('x-client-id') ?? undefined);
	const fresh = (await listUpdates(params.projectId, update.todoId)).find((u) => u.id === update.id);
	return json({ update: fresh, todo });
};

/** Delete an update and its files; its author or a project owner can. */
export const DELETE: RequestHandler = async ({ params, request, locals }) => {
	const { userId, role } = await requireMember(locals, params.projectId, { edit: true });
	const update = await getUpdate(params.projectId, params.updateId);
	if (!update) throw error(404, 'Update not found');
	if (update.authorId !== userId && role !== 'owner')
		throw error(403, 'Only the author or a project owner can delete an update');

	const keys = await deleteUpdate(update);
	await Promise.all(keys.map((k) => deleteObject(k).catch(() => undefined)));
	const todo = await broadcast(params.projectId, update.todoId, request.headers.get('x-client-id') ?? undefined);
	return json({ ok: true, todo });
};
