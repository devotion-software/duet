import { json, error } from '@sveltejs/kit';
import { requireMember } from '#lib/server/guard';
import { moveTodosToProject, MoveError } from '#lib/server/todos';
import { publish } from '#lib/server/realtime';
import type { RequestHandler } from './$types';

/** Move a task (and its subtasks) to another project the user can edit. */
export const POST: RequestHandler = async ({ params, request, locals }) => {
	const { userId } = await requireMember(locals, params.projectId, { edit: true });
	const body = await request.json().catch(() => null);
	const toProjectId = typeof body?.projectId === 'string' ? body.projectId : '';
	if (!toProjectId) throw error(400, 'Target projectId required');
	await requireMember(locals, toProjectId, { edit: true });

	let ids: string[] | null;
	try {
		ids = await moveTodosToProject(params.projectId, [params.todoId], toProjectId, userId);
	} catch (e) {
		if (e instanceof MoveError) throw error(400, e.message);
		throw e;
	}
	if (!ids) throw error(404, 'Todo not found');

	const origin = request.headers.get('x-client-id') ?? undefined;
	publish(params.projectId, { type: 'todos.deleted', origin, payload: { ids } });
	// The target may have gained tags/categories as well as tasks, so let it reload.
	publish(toProjectId, { type: 'todos.imported', origin, payload: { count: ids.length } });
	return json({ ids, projectId: toProjectId });
};
