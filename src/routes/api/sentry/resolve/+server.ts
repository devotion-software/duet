import { json, error } from '@sveltejs/kit';
import { resolveIssueUrl } from '#lib/server/sentryIssues';
import type { RequestHandler } from './$types';

/** Which Duet project a pasted Sentry issue link belongs to: the issue, or `{ error }`. */
export const POST: RequestHandler = async ({ request, locals }) => {
	if (!locals.user) throw error(401, 'Not signed in');
	const body = await request.json().catch(() => null);
	return json(await resolveIssueUrl(locals.user.id, String(body?.url ?? '')));
};
