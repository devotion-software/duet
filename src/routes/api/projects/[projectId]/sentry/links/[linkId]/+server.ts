import { json } from '@sveltejs/kit';
import { requireMember } from '#lib/server/guard';
import { listLinks, unlinkProject } from '#lib/server/sentryIssues';
import type { RequestHandler } from './$types';

/** Tasks already created from its issues are kept. */
export const DELETE: RequestHandler = async ({ params, locals }) => {
	await requireMember(locals, params.projectId, { manage: true });
	await unlinkProject(params.projectId, params.linkId);
	return json({ links: await listLinks(params.projectId) });
};
