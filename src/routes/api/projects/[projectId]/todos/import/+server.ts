import { json, error } from '@sveltejs/kit';
import { requireMember } from '#lib/server/guard';
import { importTodos, listTodos, validateRefs, type ImportDefaults } from '#lib/server/todos';
import { URGENCIES, SIZES, type Urgency, type Size } from '#lib/server/db/app.schema';
import { parseImport, GROUP_AS, type GroupAs } from '#lib/parseImport';
import { publish } from '#lib/server/realtime';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ params, request, locals }) => {
	const { userId } = await requireMember(locals, params.projectId, { edit: true });
	const body = await request.json().catch(() => null);
	const text = String(body?.text ?? '');
	const groupAs: GroupAs = GROUP_AS.includes(body?.groupAs) ? body.groupAs : 'category';
	const { items } = parseImport(text, groupAs);
	if (!items.length) throw error(400, 'Nothing to import');

	// The add-task bar's defaults, if the user chose to apply them; bad refs are dropped.
	let defaults: ImportDefaults | null = null;
	const d = body?.defaults;
	if (d && typeof d === 'object') {
		const refs = await validateRefs(params.projectId, {
			categoryId: typeof d.categoryId === 'string' ? d.categoryId : null,
			assigneeId: typeof d.assigneeId === 'string' ? d.assigneeId : null,
			tagIds: Array.isArray(d.tagIds) ? d.tagIds.filter((x: unknown) => typeof x === 'string') : []
		});
		const deadline = d.deadline ? new Date(d.deadline) : null;
		defaults = {
			...refs,
			deadline: deadline && !isNaN(deadline.getTime()) ? deadline : null,
			urgency: (URGENCIES as readonly string[]).includes(d.urgency) ? (d.urgency as Urgency) : null,
			size: (SIZES as readonly string[]).includes(d.size) ? (d.size as Size) : null
		};
	}

	const count = await importTodos(params.projectId, userId, items, defaults);
	const todos = await listTodos(params.projectId);
	publish(params.projectId, {
		type: 'todos.imported',
		origin: request.headers.get('x-client-id') ?? undefined,
		payload: { count }
	});
	return json({ count, todos });
};
