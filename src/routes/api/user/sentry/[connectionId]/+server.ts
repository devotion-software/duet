import { json, error } from '@sveltejs/kit';
import { listConnections, orBadRequest, removeConnection, replaceToken } from '#lib/server/sentryIssues';
import type { RequestHandler } from './$types';

/** Replace the connection's token. */
export const PUT: RequestHandler = async ({ params, request, locals }) => {
	if (!locals.user) throw error(401, 'Not signed in');
	const body = await request.json().catch(() => null);
	const token = String(body?.token ?? '').trim();
	if (!token || token.length > 500) throw error(400, 'Enter a token');
	if (!(await orBadRequest(replaceToken(locals.user.id, params.connectionId, token))))
		throw error(404, 'Connection not found');
	return json({ connections: await listConnections(locals.user.id) });
};

export const DELETE: RequestHandler = async ({ params, locals }) => {
	if (!locals.user) throw error(401, 'Not signed in');
	await removeConnection(locals.user.id, params.connectionId);
	return json({ connections: await listConnections(locals.user.id) });
};
