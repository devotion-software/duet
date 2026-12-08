import { json, error } from '@sveltejs/kit';
import { requireMember } from '#lib/server/guard';
import { listTodos, todoBelongsToProject } from '#lib/server/todos';
import { createUpdate, listUpdates } from '#lib/server/updates';
import { checkUploadSize, storeUpload } from '#lib/server/uploads';
import { publish } from '#lib/server/realtime';
import type { RequestHandler } from './$types';

const MAX_FILES = 10;

export const GET: RequestHandler = async ({ params, locals }) => {
	await requireMember(locals, params.projectId);
	if (!(await todoBelongsToProject(params.todoId, params.projectId))) throw error(404, 'Todo not found');
	return json({ updates: await listUpdates(params.projectId, params.todoId) });
};

/**
 * Post an update. Accepts JSON `{ body }`, or multipart form data with a `body`
 * field and up to 10 `file` fields. Needs text, files, or both.
 */
export const POST: RequestHandler = async ({ params, request, locals }) => {
	const { userId } = await requireMember(locals, params.projectId, { edit: true });
	if (!(await todoBelongsToProject(params.todoId, params.projectId))) throw error(404, 'Todo not found');

	let body: string | null = null;
	let files: File[] = [];
	if ((request.headers.get('content-type') ?? '').includes('multipart/form-data')) {
		const form = await request.formData();
		body = String(form.get('body') ?? '');
		files = form.getAll('file').filter((f): f is File => f instanceof File && f.size > 0);
	} else {
		const data = await request.json().catch(() => null);
		body = typeof data?.body === 'string' ? data.body : null;
	}
	if (!body?.trim() && !files.length) throw error(400, 'Write something or attach a file');
	if (files.length > MAX_FILES) throw error(400, `Attach at most ${MAX_FILES} files per update`);
	// Check every size before storing any, so a rejected post leaves nothing behind.
	files.forEach(checkUploadSize);

	const stored = [];
	for (const f of files) stored.push(await storeUpload(f, params.projectId, params.todoId));
	const id = await createUpdate(params.todoId, userId, body, stored);

	const update = (await listUpdates(params.projectId, params.todoId)).find((u) => u.id === id);
	const todo = (await listTodos(params.projectId)).find((t) => t.id === params.todoId);
	publish(params.projectId, {
		type: 'todo.updated',
		origin: request.headers.get('x-client-id') ?? undefined,
		payload: todo
	});
	return json({ update, todo }, { status: 201 });
};
