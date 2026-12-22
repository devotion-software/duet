import { redirect, fail } from '@sveltejs/kit';
import {
	createProject,
	updateProject,
	deleteProject,
	getMembership,
	getProjectIconKey,
	parseHiddenFields,
	setProjectIcon,
	shareProjectIcon,
	validateIconFile
} from '#lib/server/projects';
import { getHomeOverview } from '#lib/server/home';
import { publish } from '#lib/server/realtime';
import { canManage } from '#lib/server/authz';
import { parseVersionUrl } from '#lib/server/projectVersion';
import { PROJECT_STATUSES, type ProjectStatus } from '#lib/server/db/app.schema';
import { clampListWidth } from '#lib/palette';
import { sanitizeColor, sanitizeGradient } from '#lib/color';
import { sanitizeFont } from '#lib/font';
import type { Actions, PageServerLoad } from './$types';

/** Pull a safe solid accent + optional gradient out of the submitted form. */
function accentFrom(form: FormData): { color: string; accentGradient: string | null } {
	return {
		color: sanitizeColor(String(form.get('color') ?? '')) ?? '#6366f1',
		accentGradient: sanitizeGradient(String(form.get('accentGradient') ?? ''))
	};
}

export const load: PageServerLoad = async ({ parent, cookies }) => {
	const { projects } = await parent();
	// Archived projects stay out of the overview, like they do in the sidebar.
	const overview = await getHomeOverview(projects.filter((p) => p.status !== 'archived'));
	// Folder groups folded away on the home page, independent of the sidebar's.
	const collapsedFolders = (cookies.get('duet-home-collapsed') ?? '').split(',').filter(Boolean);
	return { ...overview, collapsedFolders };
};

/** The submitted font — a preset keyword or custom family name — or undefined if invalid. */
function fontFrom(form: FormData): string | undefined {
	return sanitizeFont(String(form.get('font') ?? '')) ?? undefined;
}

/** The submitted status, or undefined if missing/invalid. */
function statusFrom(form: FormData): ProjectStatus | undefined {
	const status = String(form.get('status') ?? '') as ProjectStatus;
	return PROJECT_STATUSES.includes(status) ? status : undefined;
}

/** The submitted list width: px, 0 for full width, '' for the account default; undefined if absent/invalid. */
function listWidthFrom(form: FormData): number | null | undefined {
	const raw = form.get('listWidth');
	if (raw === null) return undefined;
	if (raw === '') return null;
	const px = Number(raw);
	return Number.isFinite(px) ? clampListWidth(px) : undefined;
}

/** The submitted sidebar count setting: 'true'/'false', or 'default' for the account default. */
function countSubtasksFrom(form: FormData): boolean | null | undefined {
	const raw = form.get('countSubtasks');
	if (raw === null) return undefined;
	return raw === 'default' ? null : raw === 'true';
}

/** An uploaded image icon from the project form, if one was chosen. */
function iconFileFrom(form: FormData): File | null {
	const file = form.get('iconFile');
	return file instanceof File && file.size > 0 ? file : null;
}

/** The project whose image icon was picked to share, if any. */
function iconSourceFrom(form: FormData): string | null {
	return String(form.get('iconFrom') ?? '') || null;
}

/** Returns an error message if the user can't use `sourceId`'s image icon. */
async function validateIconSource(userId: string, sourceId: string): Promise<string | null> {
	const usable = (await getMembership(userId, sourceId)) && (await getProjectIconKey(sourceId));
	return usable ? null : 'That project image is no longer available';
}

export const actions: Actions = {
	createProject: async ({ request, locals }) => {
		if (!locals.user) return fail(401, { message: 'Not signed in' });
		const form = await request.formData();
		const name = String(form.get('name') ?? '').trim();
		if (!name) return fail(400, { message: 'A project name is required' });
		const iconFile = iconFileFrom(form);
		const iconSource = iconSourceFrom(form);
		const iconError = iconFile
			? validateIconFile(iconFile)
			: iconSource && (await validateIconSource(locals.user.id, iconSource));
		if (iconError) return fail(400, { message: iconError });

		const { id, slug } = await createProject(locals.user.id, {
			name,
			description: String(form.get('description') ?? ''),
			...accentFrom(form),
			icon: String(form.get('icon') ?? '📋'),
			font: fontFrom(form) ?? 'sans',
			status: statusFrom(form)
		});
		if (iconFile) await setProjectIcon(id, iconFile);
		else if (iconSource) await shareProjectIcon(id, iconSource);
		redirect(303, `/app/${slug}`);
	},

	updateProject: async ({ request, locals }) => {
		if (!locals.user) return fail(401, { message: 'Not signed in' });
		const form = await request.formData();
		const id = String(form.get('id') ?? '');
		if (!id) return fail(400, { message: 'Missing project' });

		const role = await getMembership(locals.user.id, id);
		if (!canManage(role)) return fail(403, { message: 'Only owners can edit the project' });
		const iconFile = iconFileFrom(form);
		const iconSource = iconSourceFrom(form);
		const iconError = iconFile
			? validateIconFile(iconFile)
			: iconSource && (await validateIconSource(locals.user.id, iconSource));
		if (iconError) return fail(400, { message: iconError });
		// Absent when the form didn't include the field (older clients); leave it unchanged then.
		const rawVersionUrl = form.get('versionUrl');
		const versionUrl = rawVersionUrl === null ? undefined : parseVersionUrl(String(rawVersionUrl));
		if (versionUrl && 'error' in versionUrl) return fail(400, { message: versionUrl.error });

		await updateProject(id, {
			name: String(form.get('name') ?? '').trim(),
			description: String(form.get('description') ?? ''),
			...accentFrom(form),
			icon: String(form.get('icon') ?? '📋'),
			font: fontFrom(form) ?? 'sans',
			status: statusFrom(form),
			hiddenFields: parseHiddenFields(form.getAll('hidden').join(',')),
			listWidth: listWidthFrom(form),
			countSubtasks: countSubtasksFrom(form),
			versionUrl: versionUrl?.url
		});
		if (iconFile) await setProjectIcon(id, iconFile);
		else if (iconSource) await shareProjectIcon(id, iconSource);
		else if (form.get('iconClear') === 'true') await setProjectIcon(id, null);
		publish(id, { type: 'project.updated', payload: { id } });
		return { success: true };
	},

	deleteProject: async ({ request, locals }) => {
		if (!locals.user) return fail(401, { message: 'Not signed in' });
		const form = await request.formData();
		const id = String(form.get('id') ?? '');
		const role = await getMembership(locals.user.id, id);
		if (!canManage(role)) return fail(403, { message: 'Only owners can delete the project' });
		await deleteProject(id);
		redirect(303, '/app');
	}
};
