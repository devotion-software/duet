import { json, error } from '@sveltejs/kit';
import { requireMember } from '#lib/server/guard';
import { publish } from '#lib/server/realtime';
import { createTaskFromIssue, orBadRequest } from '#lib/server/sentryIssues';
import { listTodos } from '#lib/server/todos';
import type { RequestHandler } from './$types';

/** Create a task from a Sentry issue, or return the open one it already has (`created: false`). */
export const POST: RequestHandler = async ({ params, request, locals }) => {
	const { userId } = await requireMember(locals, params.projectId, { edit: true });
	const body = await request.json().catch(() => null);
	const linkId = String(body?.linkId ?? '');
	const issueId = String(body?.issueId ?? '');
	if (!linkId || !/^\d{1,32}$/.test(issueId)) throw error(400, 'Choose a Sentry issue');

	const result = await orBadRequest(createTaskFromIssue(params.projectId, userId, { linkId, issueId }));
	if (!result.created) return json(result);
	const todo = (await listTodos(params.projectId)).find((t) => t.id === result.task.id);
	const origin = request.headers.get('x-client-id') ?? undefined;
	publish(params.projectId, { type: 'todo.created', origin, payload: todo });
	return json({ ...result, todo }, { status: 201 });
};
