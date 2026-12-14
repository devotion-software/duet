const BASE_URL = process.env.DUET_BASE_URL ?? 'https://duet.devotion.software';
const API_KEY = process.env.DUET_API_KEY;

if (!API_KEY) {
	throw new Error('DUET_API_KEY is not set. Create one in Duet under Settings → API keys.');
}

export class DuetApiError extends Error {
	constructor(
		public status: number,
		message: string
	) {
		super(message);
	}
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
	const res = await fetch(`${BASE_URL}${path}`, {
		method,
		headers: {
			'x-api-key': API_KEY!,
			...(body !== undefined ? { 'content-type': 'application/json' } : {})
		},
		body: body !== undefined ? JSON.stringify(body) : undefined
	});
	if (!res.ok) {
		const text = await res.text().catch(() => '');
		throw new DuetApiError(res.status, `${method} ${path} → ${res.status}: ${text || res.statusText}`);
	}
	if (res.status === 204) return undefined as T;
	return (await res.json()) as T;
}

export interface Project {
	id: string;
	slug: string;
	name: string;
	status: string;
	role: string;
	openCount: number;
	totalCount: number;
}

export interface Todo {
	id: string;
	projectId: string;
	parentId: string | null;
	title: string;
	description: string | null;
	completed: boolean;
	notDoing: boolean;
	startedAt: string | null;
	testingAt: string | null;
	onHoldAt?: string | null;
	deadline: string | null;
	urgency: string | null;
	size: string | null;
	/** Older servers send a single `assignee` instead. */
	assignees?: { id: string; name: string }[];
	assignee?: { id: string; name: string } | null;
	category: { id: string; name: string } | null;
	tags: { id: string; name: string }[];
	attachments?: Attachment[];
	/** Tasks this one waits on, in this project or another. */
	dependsOnIds?: string[];
	/** The entries of `dependsOnIds` in other projects. */
	externalDependencies?: {
		id: string;
		title: string;
		status: string;
		projectId: string;
		projectName: string;
	}[];
	updateCount?: number;
}

export interface TaskUpdate {
	id: string;
	body: string | null;
	author: { id: string; name: string; email: string } | null;
	source: 'user' | 'ai';
	createdAt: string;
	updatedAt: string;
	attachments: Attachment[];
}

export interface Attachment {
	id: string;
	name: string | null;
	mime: string | null;
	size: number | null;
	url: string;
}

export interface Label {
	id: string;
	projectId: string;
	name: string;
	color: string;
	usageCount?: number;
}

export interface Member {
	userId: string;
	name: string;
	email: string;
	role: string;
	isAi: boolean;
}

export type TaskStatus = 'open' | 'in_progress' | 'to_test' | 'on_hold' | 'done' | 'not_doing';

export function statusOf(
	t: Pick<Todo, 'completed' | 'notDoing' | 'startedAt' | 'testingAt' | 'onHoldAt'>
): TaskStatus {
	if (t.completed) return t.notDoing ? 'not_doing' : 'done';
	if (t.onHoldAt) return 'on_hold';
	if (t.testingAt) return 'to_test';
	return t.startedAt ? 'in_progress' : 'open';
}

/** Matches by exact id first, then case-insensitive name. */
function findLabel(all: Label[], ref: string) {
	const name = ref.trim().toLowerCase();
	return all.find((l) => l.id === ref) ?? all.find((l) => l.name.toLowerCase() === name);
}

async function resolveLabels(
	all: Label[],
	refs: string[],
	kind: string,
	projectId: string,
	create?: (name: string) => Promise<Label>
) {
	const out = new Map<string, string>();
	for (const ref of refs) {
		if (out.has(ref)) continue;
		let found = findLabel(all, ref);
		if (!found && create) {
			found = await create(ref.trim());
			all.push(found);
		}
		if (!found) throw new DuetApiError(404, `${kind} "${ref}" not found in project ${projectId}`);
		out.set(ref, found.id);
	}
	return out;
}

export const duet = {
	listProjects: () => request<{ projects: Project[] }>('GET', '/api/projects').then((r) => r.projects),

	listTasks: (projectId: string) =>
		request<{ todos: Todo[] }>('GET', `/api/projects/${projectId}/todos`).then((r) => r.todos),

	getTask: async (projectId: string, todoId: string) => {
		const todos = await duet.listTasks(projectId);
		const todo = todos.find((t) => t.id === todoId);
		if (!todo) throw new DuetApiError(404, `Task ${todoId} not found in project ${projectId}`);
		return todo;
	},

	/** Downloads an attachment's bytes (following the redirect to object storage, if any). */
	getAttachmentFile: async (projectId: string, attachmentId: string) => {
		const path = `/api/projects/${encodeURIComponent(projectId)}/attachments/${encodeURIComponent(attachmentId)}/raw`;
		const res = await fetch(`${BASE_URL}${path}`, { headers: { 'x-api-key': API_KEY! } });
		if (!res.ok) {
			const text = await res.text().catch(() => '');
			throw new DuetApiError(res.status, `GET ${path} → ${res.status}: ${text || res.statusText}`);
		}
		const disposition = res.headers.get('content-disposition') ?? '';
		const encoded = /filename="?([^";]+)"?/.exec(disposition)?.[1];
		let name: string | null = null;
		try {
			name = encoded ? decodeURIComponent(encoded) : null;
		} catch {
			name = encoded ?? null;
		}
		return {
			id: attachmentId,
			name,
			mime: res.headers.get('content-type')?.split(';')[0].trim() || 'application/octet-stream',
			bytes: new Uint8Array(await res.arrayBuffer())
		};
	},

	listUpdates: (projectId: string, todoId: string) =>
		request<{ updates: TaskUpdate[] }>('GET', `/api/projects/${projectId}/todos/${todoId}/updates`).then(
			(r) => r.updates
		),

	/** Posts an update (progress comment) on a task, with optional files sent as multipart. */
	postUpdate: async (
		projectId: string,
		todoId: string,
		body: string,
		files: { name: string; mime: string; bytes: Uint8Array<ArrayBuffer> }[] = []
	) => {
		const path = `/api/projects/${projectId}/todos/${todoId}/updates`;
		const form = new FormData();
		form.append('body', body);
		for (const f of files) form.append('file', new Blob([f.bytes], { type: f.mime }), f.name);
		// SvelteKit rejects form-encoded POSTs whose Origin doesn't match the site
		// (CSRF protection), and a server-side fetch sends no Origin at all, so
		// present ourselves as same-origin. The API key is what actually authorises it.
		const res = await fetch(`${BASE_URL}${path}`, {
			method: 'POST',
			headers: { 'x-api-key': API_KEY!, origin: new URL(BASE_URL).origin },
			body: form
		});
		if (!res.ok) {
			const text = await res.text().catch(() => '');
			throw new DuetApiError(res.status, `POST ${path} → ${res.status}: ${text || res.statusText}`);
		}
		return ((await res.json()) as { update: TaskUpdate }).update;
	},

	createTask: (
		projectId: string,
		input: {
			title: string;
			description?: string;
			parentId?: string | null;
			urgency?: string;
			size?: string;
			deadline?: string | null;
			categoryId?: string | null;
			assigneeIds?: string[];
			tagIds?: string[];
		}
	) =>
		request<{ todo: Todo }>('POST', `/api/projects/${projectId}/todos`, input).then((r) => r.todo),

	updateTask: (
		projectId: string,
		todoId: string,
		patch: Partial<{
			title: string;
			description: string;
			urgency: string;
			size: string;
			deadline: string | null;
			inProgress: boolean;
			toTest: boolean;
			onHold: boolean;
			categoryId: string | null;
			assigneeIds: string[];
			tagIds: string[];
			dependsOnIds: string[];
		}>
	) => request<{ todo: Todo }>('PATCH', `/api/projects/${projectId}/todos/${todoId}`, patch).then((r) => r.todo),

	listTags: (projectId: string) =>
		request<{ tags: Label[] }>('GET', `/api/projects/${projectId}/tags`).then((r) => r.tags),

	createTag: (projectId: string, input: { name: string; color?: string }) =>
		request<{ tag: Label }>('POST', `/api/projects/${projectId}/tags`, input).then((r) => r.tag),

	updateTag: (projectId: string, tagId: string, patch: { name?: string; color?: string }) =>
		request<{ tag: Label }>('PATCH', `/api/projects/${projectId}/tags/${tagId}`, patch).then((r) => r.tag),

	deleteTag: (projectId: string, tagId: string) =>
		request<{ ok: true }>('DELETE', `/api/projects/${projectId}/tags/${tagId}`),

	listCategories: (projectId: string) =>
		request<{ categories: Label[] }>('GET', `/api/projects/${projectId}/categories`).then(
			(r) => r.categories
		),

	createCategory: (projectId: string, input: { name: string; color?: string }) =>
		request<{ category: Label }>('POST', `/api/projects/${projectId}/categories`, input).then(
			(r) => r.category
		),

	updateCategory: (projectId: string, categoryId: string, patch: { name?: string; color?: string }) =>
		request<{ category: Label }>(
			'PATCH',
			`/api/projects/${projectId}/categories/${categoryId}`,
			patch
		).then((r) => r.category),

	deleteCategory: (projectId: string, categoryId: string) =>
		request<{ ok: true }>('DELETE', `/api/projects/${projectId}/categories/${categoryId}`),

	/**
	 * Maps each tag id-or-name to its id with a single listing. Unknown names are created when
	 * `create` is set (without a colour, so an existing tag's colour is never overwritten);
	 * otherwise they throw.
	 */
	resolveTagMap: async (projectId: string, refs: string[], create = false) =>
		resolveLabels(await duet.listTags(projectId), refs, 'Tag', projectId, create
			? (name) => duet.createTag(projectId, { name })
			: undefined),

	resolveTagIds: async (projectId: string, refs: string[], create = false) => [
		...new Set((await duet.resolveTagMap(projectId, refs, create)).values())
	],

	/** Maps each category id-or-name to its id, creating unknown names when `create` is set. */
	resolveCategoryMap: async (projectId: string, refs: string[], create = false) =>
		resolveLabels(await duet.listCategories(projectId), refs, 'Category', projectId, create
			? (name) => duet.createCategory(projectId, { name })
			: undefined),

	resolveCategoryId: async (projectId: string, ref: string, create = false) =>
		(await duet.resolveCategoryMap(projectId, [ref], create)).get(ref)!,

	listMembers: (projectId: string) =>
		request<{ members: Member[] }>('GET', `/api/projects/${projectId}/members`).then((r) => r.members),

	/**
	 * Maps each assignee ref (member id, email or name, case-insensitive) to a user id.
	 * Throws for anyone who isn't a member, or a name two members share: the API would
	 * otherwise quietly leave the task unassigned.
	 */
	resolveAssigneeMap: async (projectId: string, refs: string[]) => {
		const out = new Map<string, string>();
		if (!refs.length) return out;
		const members = await duet.listMembers(projectId);
		for (const ref of refs) {
			if (out.has(ref)) continue;
			const key = ref.trim().toLowerCase();
			const byId = members.find((m) => m.userId === ref);
			const matches = byId
				? [byId]
				: members.filter((m) => m.email.toLowerCase() === key || m.name.toLowerCase() === key);
			if (matches.length > 1) {
				throw new DuetApiError(
					400,
					`"${ref}" matches ${matches.length} members (${matches.map((m) => m.email).join(', ')}); use an email or id`
				);
			}
			if (!matches.length) {
				const ai = /^(ai|claude)$/.test(key) ? ' The AI member may not be enabled for this project yet.' : '';
				throw new DuetApiError(404, `"${ref}" is not a member of project ${projectId}.${ai} See list_members.`);
			}
			out.set(ref, matches[0].userId);
		}
		return out;
	},

	/** Resolves assignee refs to user ids, de-duplicated, in the order given. */
	resolveAssigneeIds: async (projectId: string, refs: string[]) => {
		const map = await duet.resolveAssigneeMap(projectId, refs);
		return [...new Set(refs.map((r) => map.get(r)!))];
	},

	/** Creates many tasks atomically (all or nothing). Returns them in input order. */
	bulkCreateTasks: (
		projectId: string,
		todos: {
			title: string;
			description?: string;
			parentId?: string;
			parentIndex?: number;
			urgency?: string;
			size?: string;
			deadline?: string;
			categoryId?: string;
			assigneeIds?: string[];
			tagIds?: string[];
		}[]
	) =>
		request<{ todos: Todo[]; reopened: Todo[] }>('POST', `/api/projects/${projectId}/todos/bulk`, { todos }),

	/** Applies one patch to many tasks atomically. Returns every task touched (incl. reopened ancestors). */
	bulkUpdateTasks: (
		projectId: string,
		ids: string[],
		patch: Partial<{
			urgency: string | null;
			size: string | null;
			deadline: string | null;
			categoryId: string | null;
			assigneeIds: string[];
			addAssigneeIds: string[];
			removeAssigneeIds: string[];
			addTagIds: string[];
			removeTagIds: string[];
			completed: boolean;
			notDoing: boolean;
			inProgress: boolean;
			toTest: boolean;
			onHold: boolean;
		}>
	) =>
		request<{ todos: Todo[] }>('PATCH', `/api/projects/${projectId}/todos/bulk`, { ids, patch }).then(
			(r) => r.todos
		),

	toggleTask: (projectId: string, todoId: string, completed: boolean, notDoing: boolean) =>
		request<{ todo: Todo }>('POST', `/api/projects/${projectId}/todos/${todoId}/toggle`, {
			completed,
			notDoing
		}).then((r) => r.todo),

	/** Sets a task's status by calling whichever of PATCH/toggle actually changes it. */
	setTaskStatus: async (projectId: string, todoId: string, status: TaskStatus) => {
		const current = await duet.getTask(projectId, todoId);
		if (status === 'done' || status === 'not_doing') {
			return duet.toggleTask(projectId, todoId, true, status === 'not_doing');
		}
		if (current.completed) {
			await duet.toggleTask(projectId, todoId, false, false);
		}
		return duet.updateTask(projectId, todoId, {
			inProgress: status === 'in_progress',
			toTest: status === 'to_test',
			onHold: status === 'on_hold'
		});
	},

	/** Moves a task (with its subtasks) to another project; returns the moved ids. */
	moveTask: (projectId: string, todoId: string, toProjectId: string) =>
		request<{ ids: string[]; projectId: string }>('POST', `/api/projects/${projectId}/todos/${todoId}/move`, {
			projectId: toProjectId
		})
};
