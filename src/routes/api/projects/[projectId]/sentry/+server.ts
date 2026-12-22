import { json } from '@sveltejs/kit';
import { requireMember } from '#lib/server/guard';
import { projectIssues } from '#lib/server/sentryIssues';
import type { RequestHandler } from './$types';

/** How many unresolved Sentry issues the project has, for the button on its page. */
export const GET: RequestHandler = async ({ params, locals }) => {
	await requireMember(locals, params.projectId);
	const { linked, issues, more, problems, unavailable } = await projectIssues(params.projectId);
	return json({ linked, count: issues.length, more, problems, unavailable });
};
