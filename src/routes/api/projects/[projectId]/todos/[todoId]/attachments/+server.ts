import { json, error } from '@sveltejs/kit';
import { requireMember } from '#lib/server/guard';
import { addAttachment, listTodos, todoBelongsToProject } from '#lib/server/todos';
import { storeUpload } from '#lib/server/uploads';
import { publish } from '#lib/server/realtime';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ params, request, locals }) => {
	const { userId } = await requireMember(locals, params.projectId, { edit: true });
	if (!(await todoBelongsToProject(params.todoId, params.projectId)))
		throw error(404, 'Todo not found');

	const form = await request.formData();
	const file = form.get('file');
	if (!(file instanceof File)) throw error(400, 'No file provided');

	const stored = await storeUpload(file, params.projectId, params.todoId);
	const att = await addAttachment(params.todoId, stored, userId);
	const url = `/api/projects/${params.projectId}/attachments/${stored.id}/raw`;

	// Broadcast the updated todo so other sessions pick up the new image.
	const todo = (await listTodos(params.projectId)).find((t) => t.id === params.todoId);
	publish(params.projectId, {
		type: 'todo.updated',
		origin: request.headers.get('x-client-id') ?? undefined,
		payload: todo
	});

	return json({ attachment: { id: att.id, name: att.name, mime: att.mime, size: att.size, url } }, { status: 201 });
};
