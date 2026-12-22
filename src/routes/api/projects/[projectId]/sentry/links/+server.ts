import { json, error } from '@sveltejs/kit';
import { requireMember } from '#lib/server/guard';
import { linkProject, listLinkableProjects, listLinks, orBadRequest } from '#lib/server/sentryIssues';
import type { RequestHandler } from './$types';

/** The project's Sentry links, and the Sentry projects this owner's own connections can add. */
export const GET: RequestHandler = async ({ params, locals }) => {
	const { userId } = await requireMember(locals, params.projectId, { manage: true });
	const [links, connections] = await Promise.all([
		listLinks(params.projectId),
		listLinkableProjects(userId)
	]);
	return json({ links, connections });
};

export const POST: RequestHandler = async ({ params, request, locals }) => {
	const { userId } = await requireMember(locals, params.projectId, { manage: true });
	const body = await request.json().catch(() => null);
	const connectionId = String(body?.connectionId ?? '');
	const sentryProjectId = String(body?.sentryProjectId ?? '');
	if (!connectionId || !/^\d{1,32}$/.test(sentryProjectId)) throw error(400, 'Choose a Sentry project');
	await orBadRequest(linkProject(params.projectId, userId, { connectionId, sentryProjectId }));
	return json({ links: await listLinks(params.projectId) }, { status: 201 });
};
