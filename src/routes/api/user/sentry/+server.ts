import { json, error } from '@sveltejs/kit';
import { addConnection, listConnections, orBadRequest } from '#lib/server/sentryIssues';
import { isOrgSlug } from '#lib/sentryIssues';
import type { RequestHandler } from './$types';

/** Connect one of the user's Sentry organisations. The token is checked first and never returned. */
export const POST: RequestHandler = async ({ request, locals }) => {
	if (!locals.user) throw error(401, 'Not signed in');
	const body = await request.json().catch(() => null);
	const orgSlug = String(body?.orgSlug ?? '').trim().toLowerCase();
	const token = String(body?.token ?? '').trim();
	if (!isOrgSlug(orgSlug)) throw error(400, 'Enter the organisation’s slug, like “acme” in acme.sentry.io');
	if (!token || token.length > 500) throw error(400, 'Enter a token');
	await orBadRequest(addConnection(locals.user.id, orgSlug, token));
	return json({ connections: await listConnections(locals.user.id) }, { status: 201 });
};
