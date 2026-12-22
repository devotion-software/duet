import { json, error } from '@sveltejs/kit';
import { listConnections, orBadRequest, removeConnection, updateConnection } from '#lib/server/sentryIssues';
import type { RequestHandler } from './$types';

/** Replace the connection's token, set its installation id, or both. */
export const PUT: RequestHandler = async ({ params, request, locals }) => {
	if (!locals.user) throw error(401, 'Not signed in');
	const body = await request.json().catch(() => null);
	const token = String(body?.token ?? '').trim();
	const installationId = String(body?.installationId ?? '').trim().toLowerCase();
	if (token.length > 500 || (!token && !installationId)) throw error(400, 'Enter a token or installation ID');
	if (installationId && !/^[0-9a-f-]{32,36}$/.test(installationId))
		throw error(400, 'That doesn’t look like an installation ID');
	const changes = { token: token || undefined, installationId: installationId || undefined };
	if (!(await orBadRequest(updateConnection(locals.user.id, params.connectionId, changes))))
		throw error(404, 'Connection not found');
	return json({ connections: await listConnections(locals.user.id) });
};

export const DELETE: RequestHandler = async ({ params, locals }) => {
	if (!locals.user) throw error(401, 'Not signed in');
	await removeConnection(locals.user.id, params.connectionId);
	return json({ connections: await listConnections(locals.user.id) });
};
