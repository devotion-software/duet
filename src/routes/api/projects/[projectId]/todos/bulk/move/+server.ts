import { json, error } from '@sveltejs/kit';
import { requireMember } from '#lib/server/guard';
import { moveTodosToProject, MoveError } from '#lib/server/todos';
import { publish } from '#lib/server/realtime';
import type { RequestHandler } from './$types';

/** Move several tasks (and their subtasks) to another project the user can edit. */
export const POST: RequestHandler = async ({ params, request, locals }) => {
	const { userId } = await requireMember(locals, params.projectId, { edit: true });
	const body = await request.json().catch(() => null);
	const toProjectId = typeof body?.projectId === 'string' ? body.projectId : '';
	const ids: string[] = Array.isArray(body?.ids)
		? body.ids.filter((id: unknown): id is string => typeof id === 'string')
		: [];
	if (!toProjectId) throw error(400, 'Target projectId required');
	if (!ids.length) throw error(400, 'ids required');
	if (ids.length > 500) throw error(400, 'Too many tasks at once');
	await requireMember(locals, toProjectId, { edit: true });

	let moved: string[] | null;
	try {
		moved = await moveTodosToProject(params.projectId, ids, toProjectId, userId);
	} catch (e) {
		if (e instanceof MoveError) throw error(400, e.message);
		throw e;
	}
	if (!moved) throw error(404, 'Todo not found');

	const origin = request.headers.get('x-client-id') ?? undefined;
	publish(params.projectId, { type: 'todos.deleted', origin, payload: { ids: moved } });
	// The target may have gained tags/categories as well as tasks, so let it reload.
	publish(toProjectId, { type: 'todos.imported', origin, payload: { count: moved.length } });
	return json({ ids: moved, projectId: toProjectId });
};
