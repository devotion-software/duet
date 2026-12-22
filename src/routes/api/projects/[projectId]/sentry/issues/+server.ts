import { json } from '@sveltejs/kit';
import { requireMember } from '#lib/server/guard';
import { currentTasks, projectIssues } from '#lib/server/sentryIssues';
import type { RequestHandler } from './$types';

/** The unresolved issues themselves, with the open task each one already has. */
export const GET: RequestHandler = async ({ params, locals }) => {
	const { userId } = await requireMember(locals, params.projectId);
	const result = await projectIssues(params.projectId);
	const tasks = await currentTasks(
		result.issues.map((i) => i.id),
		userId
	);
	return json({ ...result, tasks });
};
