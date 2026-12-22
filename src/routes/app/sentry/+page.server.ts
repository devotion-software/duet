import { error, redirect } from '@sveltejs/kit';
import { resolveIssueUrl } from '#lib/server/sentryIssues';
import type { PageServerLoad } from './$types';

/**
 * Where the bookmarklet lands, with the Sentry page's address in `url`. It only shows the
 * issue: any site can link here, so creating the task takes a click. An issue that already has
 * an open task goes straight to it.
 */
export const load: PageServerLoad = async ({ locals, url }) => {
	if (!locals.user) error(401, 'Not signed in');
	const resolved = await resolveIssueUrl(locals.user.id, url.searchParams.get('url') ?? '');
	if ('task' in resolved && resolved.task?.slug)
		redirect(303, `/app/${resolved.task.slug}?task=${resolved.task.id}`);
	return { resolved };
};
