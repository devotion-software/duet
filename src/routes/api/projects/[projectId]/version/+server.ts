import { json } from '@sveltejs/kit';
import { db } from '#lib/server/db';
import { projects } from '#lib/server/db/app.schema';
import { requireMember } from '#lib/server/guard';
import { getProjectVersion } from '#lib/server/projectVersion';
import { getSecretByName } from '#lib/server/secrets';
import { eq } from 'drizzle-orm';
import type { RequestHandler } from './$types';

/**
 * The version read from the project's version URL: `{ version }`, `{ error }`, or `{}` when
 * none is set. The project's MONITOR_TOKEN secret, if any, is sent along with the request.
 */
export const GET: RequestHandler = async ({ params, locals }) => {
	await requireMember(locals, params.projectId);
	const [row] = await db
		.select({ versionUrl: projects.versionUrl })
		.from(projects)
		.where(eq(projects.id, params.projectId))
		.limit(1);
	if (!row?.versionUrl) return json({});
	// Sent as a Bearer token when the project has one; never returned to the browser.
	const token = await getSecretByName(params.projectId, 'MONITOR_TOKEN').catch(() => null);
	return json(await getProjectVersion(row.versionUrl, token));
};
