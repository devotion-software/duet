import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, extname, join, resolve } from 'node:path';
import { duet, statusOf, DuetApiError, type Todo, type Label, type TaskUpdate, type Attachment } from './client.js';

const server = new McpServer({ name: 'duet', version: '0.4.0' });

function attachmentSummary(a: Attachment) {
	return { id: a.id, name: a.name, mime: a.mime, size: a.size };
}

function updateSummary(u: TaskUpdate) {
	return {
		id: u.id,
		author: u.author ? u.author.name || u.author.email : null,
		byAi: u.source === 'ai',
		createdAt: u.createdAt,
		edited: u.updatedAt !== u.createdAt,
		body: u.body,
		attachments: u.attachments.map(attachmentSummary)
	};
}

function summarize(t: Todo) {
	return {
		id: t.id,
		title: t.title,
		status: statusOf(t),
		description: t.description,
		urgency: t.urgency,
		size: t.size,
		deadline: t.deadline,
		assignees: (t.assignees ?? (t.assignee ? [t.assignee] : [])).map((a) => a.name),
		category: t.category?.name ?? null,
		tags: t.tags.map((tag) => tag.name),
		parentId: t.parentId,
		dependsOn: t.dependsOnIds ?? [],
		...(t.externalDependencies?.length
			? {
					dependsOnInOtherProjects: t.externalDependencies.map((d) => ({
						id: d.id,
						title: d.title,
						status: d.status,
						project: d.projectName
					}))
				}
			: {}),
		updateCount: t.updateCount ?? 0,
		attachmentCount: t.attachments?.length ?? 0
	};
}

/** Image types Claude can view directly; anything else is described instead. */
const VIEWABLE_IMAGES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const TEXT_TYPES = new Set(['text/plain', 'text/csv', 'text/markdown']);
// Bigger images are rejected by the model, and big text floods the context; both get saved to disk instead.
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_TEXT_BYTES = 200 * 1024;

function defaultAttachmentDir(projectId: string, taskId?: string) {
	return join(tmpdir(), 'duet-attachments', projectId, ...(taskId ? [taskId] : []));
}

/** Writes an attachment into `directory`, prefixing the id so same-named files don't collide. */
async function saveAttachment(file: { id: string; name: string | null; bytes: Uint8Array }, directory: string) {
	const safe = (file.name ?? 'file').replace(/[^a-zA-Z0-9._-]/g, '_').replace(/^\.+/, '').slice(0, 120) || 'file';
	await mkdir(directory, { recursive: true });
	const path = join(resolve(directory), `${file.id}-${safe}`);
	await writeFile(path, file.bytes);
	return path;
}

function label(l: Label) {
	return { id: l.id, name: l.name, color: l.color, ...(l.usageCount !== undefined ? { usageCount: l.usageCount } : {}) };
}

const colorSchema = z
	.string()
	.regex(/^#[0-9a-fA-F]{6}$/)
	.describe('Hex colour, e.g. #3b82f6');

const categoryRef = z
	.string()
	.nullable()
	.optional()
	.describe('Category id or name (created if it does not exist), or null to clear');

const MEMBER_REF = 'id, email or name (see list_members; the AI member is named "AI")';
const assigneeRefs = (what: string) =>
	z.array(z.string()).optional().describe(`${what} Each is a member's ${MEMBER_REF}.`);

const tagRefs = (what: string) =>
	z.array(z.string()).optional().describe(`${what} Tag ids or names; unknown names are created.`);

/** Works out the new tagIds for a task from replace/add/remove inputs, or undefined if unchanged. */
async function nextTagIds(
	projectId: string,
	current: string[],
	input: { tags?: string[]; addTags?: string[]; removeTags?: string[] }
) {
	if (!input.tags && !input.addTags?.length && !input.removeTags?.length) return undefined;
	let ids = input.tags ? await duet.resolveTagIds(projectId, input.tags, true) : [...current];
	if (input.addTags?.length) ids.push(...(await duet.resolveTagIds(projectId, input.addTags, true)));
	if (input.removeTags?.length) {
		const all = await duet.listTags(projectId);
		const names = new Set(input.removeTags.map((r) => r.trim().toLowerCase()));
		const drop = new Set(
			all.filter((t) => input.removeTags!.includes(t.id) || names.has(t.name.toLowerCase())).map((t) => t.id)
		);
		ids = ids.filter((id) => !drop.has(id));
	}
	return [...new Set(ids)];
}

function text(data: unknown) {
	return { content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] };
}

function toolError(e: unknown) {
	const message = e instanceof DuetApiError ? e.message : e instanceof Error ? e.message : String(e);
	return { content: [{ type: 'text' as const, text: message }], isError: true };
}

server.registerTool(
	'list_projects',
	{
		title: 'List Duet projects',
		description: "List the Duet projects the authenticated user is a member of, with open/total task counts."
	},
	async () => {
		try {
			const projects = await duet.listProjects();
			return text(
				projects.map((p) => ({
					id: p.id,
					slug: p.slug,
					name: p.name,
					status: p.status,
					role: p.role,
					openCount: p.openCount,
					totalCount: p.totalCount
				}))
			);
		} catch (e) {
			return toolError(e);
		}
	}
);

server.registerTool(
	'list_tasks',
	{
		title: 'List tasks in a Duet project',
		description: 'List tasks (todos) in a Duet project, optionally filtered by status.',
		inputSchema: {
			projectId: z.string().describe('Project id, from list_projects'),
			status: z
				.enum(['open', 'in_progress', 'to_test', 'on_hold', 'done', 'not_doing'])
				.optional()
				.describe('Only return tasks in this status')
		}
	},
	async ({ projectId, status }) => {
		try {
			const todos = await duet.listTasks(projectId);
			const filtered = status ? todos.filter((t) => statusOf(t) === status) : todos;
			return text(filtered.map(summarize));
		} catch (e) {
			return toolError(e);
		}
	}
);

server.registerTool(
	'list_members',
	{
		title: 'List project members',
		description:
			'List the members of a Duet project: the people (and the AI member, if enabled) a task can be assigned to.',
		inputSchema: { projectId: z.string() }
	},
	async ({ projectId }) => {
		try {
			const members = await duet.listMembers(projectId);
			return text(
				members.map((m) => ({ id: m.userId, name: m.name, email: m.isAi ? null : m.email, role: m.role, isAi: m.isAi }))
			);
		} catch (e) {
			return toolError(e);
		}
	}
);

server.registerTool(
	'get_task',
	{
		title: 'Get a single task',
		description:
			'Get full details for one task, including its attachments and its updates: comments people (or agents) ' +
			'have posted on it, oldest first, often feedback on work done so far. Read the updates before working on ' +
			'a task. Fetch any attachment, on the task or on an update, with get_attachment.',
		inputSchema: {
			projectId: z.string(),
			taskId: z.string()
		}
	},
	async ({ projectId, taskId }) => {
		try {
			const [task, updates] = await Promise.all([
				duet.getTask(projectId, taskId),
				duet.listUpdates(projectId, taskId)
			]);
			const { attachmentCount: _, ...rest } = summarize(task);
			return text({
				...rest,
				attachments: (task.attachments ?? []).map(attachmentSummary),
				updates: updates.map(updateSummary)
			});
		} catch (e) {
			return toolError(e);
		}
	}
);

server.registerTool(
	'get_attachment',
	{
		title: 'Get a task attachment',
		description:
			"Fetch one of a task's attachments, or a file attached to one of its updates (ids come from get_task). PNG, JPEG, GIF and WebP images (up to 5MB) are returned as images you can see; plain text, CSV and Markdown as text. Any other file (PDF, Office documents, video, zip, ...) is saved to a local folder and its path returned, so you can open it with your own file tools.",
		inputSchema: {
			projectId: z.string(),
			attachmentId: z.string(),
			directory: z
				.string()
				.optional()
				.describe('Folder to save non-inline files into; defaults to a temp folder')
		}
	},
	async ({ projectId, attachmentId, directory }) => {
		try {
			const file = await duet.getAttachmentFile(projectId, attachmentId);
			const { bytes, mime } = file;
			if (VIEWABLE_IMAGES.has(mime) && bytes.length <= MAX_IMAGE_BYTES) {
				return { content: [{ type: 'image' as const, data: Buffer.from(bytes).toString('base64'), mimeType: mime }] };
			}
			if (TEXT_TYPES.has(mime) && bytes.length <= MAX_TEXT_BYTES) {
				return { content: [{ type: 'text' as const, text: new TextDecoder().decode(bytes) }] };
			}
			const path = await saveAttachment(file, directory ?? defaultAttachmentDir(projectId));
			return text({ attachmentId, name: file.name, mime, size: bytes.length, savedTo: path });
		} catch (e) {
			return toolError(e);
		}
	}
);

server.registerTool(
	'download_task_attachments',
	{
		title: "Download all of a task's attachments",
		description:
			"Save every attachment on a task, and every file attached to its updates, of any file type, to a local folder and return each file's path. Open them with your own file tools.",
		inputSchema: {
			projectId: z.string(),
			taskId: z.string(),
			directory: z.string().optional().describe('Folder to save into; defaults to a temp folder')
		}
	},
	async ({ projectId, taskId, directory }) => {
		try {
			const [task, updates] = await Promise.all([
				duet.getTask(projectId, taskId),
				duet.listUpdates(projectId, taskId)
			]);
			const dir = directory ?? defaultAttachmentDir(projectId, taskId);
			const wanted = [
				...(task.attachments ?? []).map((a) => ({ a, updateId: undefined as string | undefined })),
				...updates.flatMap((u) => u.attachments.map((a) => ({ a, updateId: u.id })))
			];
			const files = [];
			for (const { a, updateId } of wanted) {
				try {
					const file = await duet.getAttachmentFile(projectId, a.id);
					files.push({ attachmentId: a.id, updateId, name: a.name ?? file.name, mime: file.mime, size: file.bytes.length, savedTo: await saveAttachment({ ...file, name: a.name ?? file.name }, dir) });
				} catch (e) {
					files.push({ attachmentId: a.id, updateId, name: a.name, error: e instanceof Error ? e.message : String(e) });
				}
			}
			return text({ taskId, directory: dir, files });
		} catch (e) {
			return toolError(e);
		}
	}
);

server.registerTool(
	'create_task',
	{
		title: 'Create a task',
		description: 'Create a new task (or subtask) in a Duet project.',
		inputSchema: {
			projectId: z.string(),
			title: z.string(),
			description: z.string().optional(),
			parentId: z.string().optional().describe('Set to create this as a subtask'),
			urgency: z.enum(['low', 'medium', 'high', 'urgent']).optional(),
			size: z.enum(['xs', 's', 'm', 'l', 'xl']).optional(),
			deadline: z.string().optional().describe('ISO date'),
			category: categoryRef,
			assignees: assigneeRefs('Members to assign; a task can have several.'),
			tags: tagRefs('Tags to apply.')
		}
	},
	async ({ projectId, category, assignees, tags, ...fields }) => {
		try {
			const categoryId = category ? await duet.resolveCategoryId(projectId, category, true) : null;
			const assigneeIds = assignees?.length ? await duet.resolveAssigneeIds(projectId, assignees) : [];
			const tagIds = tags?.length ? await duet.resolveTagIds(projectId, tags, true) : [];
			return text(
				summarize(await duet.createTask(projectId, { ...fields, categoryId, assigneeIds, tagIds }))
			);
		} catch (e) {
			return toolError(e);
		}
	}
);

server.registerTool(
	'update_task_status',
	{
		title: 'Update a task status',
		description:
			'Move a task through its workflow: open, in_progress, to_test, on_hold, done, or not_doing. ' +
			'Every change made through this tool is recorded against the task as an AI-agent edit.',
		inputSchema: {
			projectId: z.string(),
			taskId: z.string(),
			status: z.enum(['open', 'in_progress', 'to_test', 'on_hold', 'done', 'not_doing'])
		}
	},
	async ({ projectId, taskId, status }) => {
		try {
			return text(summarize(await duet.setTaskStatus(projectId, taskId, status)));
		} catch (e) {
			return toolError(e);
		}
	}
);

server.registerTool(
	'update_task',
	{
		title: 'Edit a task',
		description:
			"Update a task's title, description, urgency, size, deadline, category, assignees, tags or dependencies. " +
			'Use `tags` to replace the whole tag set, or `addTags`/`removeTags` to change it incrementally; ' +
			'`assignees`, `addAssignees` and `removeAssignees` work the same way. ' +
			'`dependsOn` replaces the tasks this one waits on, from this project or any other you belong to; while ' +
			'any is still open, the task is shown in a separate "Waiting" section. Tasks may not wait on each other in a loop.',
		inputSchema: {
			projectId: z.string(),
			taskId: z.string(),
			title: z.string().optional(),
			description: z.string().optional(),
			urgency: z.enum(['low', 'medium', 'high', 'urgent']).optional(),
			size: z.enum(['xs', 's', 'm', 'l', 'xl']).optional(),
			deadline: z.string().nullable().optional().describe('ISO date, or null to clear'),
			category: categoryRef,
			assignees: assigneeRefs('Replace everyone assigned to the task with these. Pass [] to unassign everyone.'),
			addAssignees: assigneeRefs('Also assign these members.'),
			removeAssignees: assigneeRefs('Unassign these members.'),
			tags: tagRefs('Replace all tags on the task with these. Pass [] to clear.'),
			addTags: tagRefs('Add these tags to the task.'),
			removeTags: z
				.array(z.string())
				.optional()
				.describe('Remove these tags (ids or names) from the task. The tags themselves are kept.'),
			dependsOn: z
				.array(z.string())
				.optional()
				.describe('Ids of tasks (any of your projects) this one waits on (replaces the list). Pass [] to clear.')
		}
	},
	async ({
		projectId,
		taskId,
		category,
		assignees,
		addAssignees,
		removeAssignees,
		tags,
		addTags,
		removeTags,
		dependsOn,
		...fields
	}) => {
		try {
			const patch: Parameters<typeof duet.updateTask>[2] = { ...fields };
			if (dependsOn !== undefined) patch.dependsOnIds = dependsOn;
			if (assignees || addAssignees?.length || removeAssignees?.length) {
				const base = assignees
					? await duet.resolveAssigneeIds(projectId, assignees)
					: (await duet.getTask(projectId, taskId)).assignees?.map((a) => a.id) ?? [];
				const add = await duet.resolveAssigneeIds(projectId, addAssignees ?? []);
				const remove = new Set(await duet.resolveAssigneeIds(projectId, removeAssignees ?? []));
				patch.assigneeIds = [...new Set([...base, ...add])].filter((id) => !remove.has(id));
			}
			if (category !== undefined) {
				patch.categoryId = category === null ? null : await duet.resolveCategoryId(projectId, category, true);
			}
			if (tags || addTags?.length || removeTags?.length) {
				const current = tags ? [] : (await duet.getTask(projectId, taskId)).tags.map((t) => t.id);
				const tagIds = await nextTagIds(projectId, current, { tags, addTags, removeTags });
				if (tagIds) patch.tagIds = tagIds;
			}
			if (!Object.keys(patch).length) throw new Error('Nothing to update');
			return text(summarize(await duet.updateTask(projectId, taskId, patch)));
		} catch (e) {
			return toolError(e);
		}
	}
);

// Upload types by extension, for files an agent attaches from disk.
const MIME_BY_EXT: Record<string, string> = {
	'.png': 'image/png',
	'.jpg': 'image/jpeg',
	'.jpeg': 'image/jpeg',
	'.gif': 'image/gif',
	'.webp': 'image/webp',
	'.pdf': 'application/pdf',
	'.txt': 'text/plain',
	'.log': 'text/plain',
	'.csv': 'text/csv',
	'.md': 'text/markdown',
	'.json': 'application/json',
	'.zip': 'application/zip',
	'.mp4': 'video/mp4',
	'.mov': 'video/quicktime',
	'.webm': 'video/webm'
};

server.registerTool(
	'list_task_updates',
	{
		title: "List a task's updates",
		description:
			'List the updates (progress comments) posted on a task, oldest first, with their authors and attached ' +
			'files. Fetch an attached file with get_attachment.',
		inputSchema: { projectId: z.string(), taskId: z.string() }
	},
	async ({ projectId, taskId }) => {
		try {
			const updates = await duet.listUpdates(projectId, taskId);
			return text(
				updates.map(updateSummary)
			);
		} catch (e) {
			return toolError(e);
		}
	}
);

server.registerTool(
	'add_task_update',
	{
		title: 'Post an update on a task',
		description:
			'Post an update (a progress comment, markdown) on a task, e.g. what you changed or found. ' +
			'Optionally attach local files such as screenshots by absolute path (up to 10).',
		inputSchema: {
			projectId: z.string(),
			taskId: z.string(),
			body: z.string().describe('Markdown text of the update'),
			files: z.array(z.string()).max(10).optional().describe('Absolute paths of local files to attach')
		}
	},
	async ({ projectId, taskId, body, files }) => {
		try {
			const uploads = await Promise.all(
				(files ?? []).map(async (p) => ({
					name: basename(p),
					mime: MIME_BY_EXT[extname(p).toLowerCase()] ?? 'application/octet-stream',
					bytes: new Uint8Array(await readFile(p))
				}))
			);
			const update = await duet.postUpdate(projectId, taskId, body, uploads);
			return text({ id: update.id, createdAt: update.createdAt, attachments: update.attachments.length });
		} catch (e) {
			return toolError(e);
		}
	}
);

server.registerTool(
	'move_task',
	{
		title: 'Move a task to another project',
		description:
			'Move a task, with all its subtasks, to another project you can edit. It lands at the top of that ' +
			"project's list. Categories and tags are matched by name there (created if missing); assignees who " +
			"aren't members of the target are unassigned; its dependencies are kept.",
		inputSchema: {
			projectId: z.string().describe('The project the task is in now'),
			taskId: z.string(),
			toProjectId: z.string().describe('The project to move it to, from list_projects')
		}
	},
	async ({ projectId, taskId, toProjectId }) => {
		try {
			const { ids } = await duet.moveTask(projectId, taskId, toProjectId);
			return text({ moved: ids.length, taskId, projectId: toProjectId });
		} catch (e) {
			return toolError(e);
		}
	}
);

// ─── Bulk ───────────────────────────────────────────────────────────────────
const MAX_BULK = 100;
const urgencySchema = z.enum(['low', 'medium', 'high', 'urgent']);
const sizeSchema = z.enum(['xs', 's', 'm', 'l', 'xl']);
const statusSchema = z.enum(['open', 'in_progress', 'to_test', 'on_hold', 'done', 'not_doing']);

server.registerTool(
	'bulk_create_tasks',
	{
		title: 'Create many tasks',
		description:
			`Create up to ${MAX_BULK} tasks in one call, in the order given. A task can be made a subtask of an ` +
			'existing task (parentId) or of an earlier task in the same call (parentIndex). Tags and categories ' +
			'are matched by id or name; unknown names are created. Assignees must be project members. ' +
			'All or nothing: if any task is invalid, none are created.',
		inputSchema: {
			projectId: z.string(),
			tasks: z
				.array(
					z.object({
						title: z.string(),
						description: z.string().optional(),
						parentId: z.string().optional().describe('Existing task to nest this under'),
						parentIndex: z
							.number()
							.int()
							.min(0)
							.optional()
							.describe('Index of an earlier task in this list to nest this under'),
						urgency: urgencySchema.optional(),
						size: sizeSchema.optional(),
						deadline: z.string().optional().describe('ISO date'),
						category: z.string().optional().describe('Category id or name'),
						assignees: z.array(z.string()).optional().describe(`Members to assign: each a ${MEMBER_REF}`),
						tags: z.array(z.string()).optional().describe('Tag ids or names')
					})
				)
				.min(1)
				.max(MAX_BULK)
		}
	},
	async ({ projectId, tasks }) => {
		try {
			tasks.forEach((t, i) => {
				if (t.parentIndex !== undefined && t.parentIndex >= i)
					throw new Error(`tasks[${i}].parentIndex must refer to an earlier task`);
				if (t.parentIndex !== undefined && t.parentId)
					throw new Error(`tasks[${i}] has both parentId and parentIndex`);
			});
			// Resolve every tag/category name up front so each is looked up (or created) once.
			const tagIds = await duet.resolveTagMap(projectId, tasks.flatMap((t) => t.tags ?? []), true);
			const categoryIds = await duet.resolveCategoryMap(
				projectId,
				tasks.flatMap((t) => (t.category ? [t.category] : [])),
				true
			);
			const assigneeIds = await duet.resolveAssigneeMap(
				projectId,
				tasks.flatMap((t) => t.assignees ?? [])
			);
			const { todos, reopened } = await duet.bulkCreateTasks(
				projectId,
				tasks.map(({ category, assignees, tags, ...t }) => ({
					...t,
					categoryId: category ? categoryIds.get(category) : undefined,
					assigneeIds: [...new Set((assignees ?? []).map((a) => assigneeIds.get(a)!))],
					tagIds: [...new Set((tags ?? []).map((n) => tagIds.get(n)!))]
				}))
			);
			return text({
				created: todos.map(summarize),
				...(reopened.length ? { reopenedParents: reopened.map(summarize) } : {})
			});
		} catch (e) {
			return toolError(e);
		}
	}
);

server.registerTool(
	'bulk_update_tasks',
	{
		title: 'Update many tasks',
		description:
			'Apply the same changes to many tasks at once, atomically: status, urgency, size, deadline, category, ' +
			'assignees (replace, add or remove) and adding/removing tags. To give tasks different titles or descriptions, use update_task per task. ' +
			'Returns every task touched, including parents reopened as a side effect.',
		inputSchema: {
			projectId: z.string(),
			taskIds: z.array(z.string()).min(1),
			status: statusSchema.optional(),
			urgency: urgencySchema.nullable().optional().describe('null to clear'),
			size: sizeSchema.nullable().optional().describe('null to clear'),
			deadline: z.string().nullable().optional().describe('ISO date, or null to clear'),
			category: categoryRef,
			assignees: assigneeRefs('Replace everyone assigned to every task with these. Pass [] to unassign everyone.'),
			addAssignees: assigneeRefs('Also assign these members to every task.'),
			removeAssignees: assigneeRefs('Unassign these members from every task.'),
			addTags: tagRefs('Add these tags to every task.'),
			removeTags: z
				.array(z.string())
				.optional()
				.describe('Remove these tags (ids or names) from every task. The tags themselves are kept.')
		}
	},
	async ({
		projectId,
		taskIds,
		status,
		category,
		assignees,
		addAssignees,
		removeAssignees,
		addTags,
		removeTags,
		...fields
	}) => {
		try {
			const patch: Parameters<typeof duet.bulkUpdateTasks>[2] = { ...fields };
			if (status === 'done' || status === 'not_doing') {
				patch.completed = true;
				patch.notDoing = status === 'not_doing';
			} else if (status) {
				patch.completed = false;
				patch.inProgress = status === 'in_progress';
				patch.toTest = status === 'to_test';
				patch.onHold = status === 'on_hold';
			}
			if (category !== undefined) {
				patch.categoryId = category === null ? null : await duet.resolveCategoryId(projectId, category, true);
			}
			if (assignees) patch.assigneeIds = await duet.resolveAssigneeIds(projectId, assignees);
			if (addAssignees?.length) patch.addAssigneeIds = await duet.resolveAssigneeIds(projectId, addAssignees);
			if (removeAssignees?.length)
				patch.removeAssigneeIds = await duet.resolveAssigneeIds(projectId, removeAssignees);
			if (addTags?.length) patch.addTagIds = await duet.resolveTagIds(projectId, addTags, true);
			if (removeTags?.length) {
				const all = await duet.listTags(projectId);
				const names = new Set(removeTags.map((r) => r.trim().toLowerCase()));
				patch.removeTagIds = all
					.filter((t) => removeTags.includes(t.id) || names.has(t.name.toLowerCase()))
					.map((t) => t.id);
				if (!patch.removeTagIds.length) delete patch.removeTagIds;
			}
			if (!Object.keys(patch).length) throw new Error('Nothing to update');
			return text((await duet.bulkUpdateTasks(projectId, [...new Set(taskIds)], patch)).map(summarize));
		} catch (e) {
			return toolError(e);
		}
	}
);

// ─── Tags & categories ──────────────────────────────────────────────────────
for (const kind of ['tag', 'category'] as const) {
	const plural = kind === 'tag' ? 'tags' : 'categories';
	const api =
		kind === 'tag'
			? { list: duet.listTags, create: duet.createTag, update: duet.updateTag, remove: duet.deleteTag }
			: {
					list: duet.listCategories,
					create: duet.createCategory,
					update: duet.updateCategory,
					remove: duet.deleteCategory
				};
	const idKey = `${kind}Id` as const;
	const resolve = async (projectId: string, ref: string) =>
		kind === 'tag'
			? (await duet.resolveTagIds(projectId, [ref]))[0]
			: await duet.resolveCategoryId(projectId, ref);
	const note =
		kind === 'tag'
			? 'A task can have many tags.'
			: 'A task has at most one category.';

	server.registerTool(
		`list_${plural}`,
		{
			title: `List ${plural}`,
			description: `List the ${plural} defined in a project, with how many tasks use each. ${note}`,
			inputSchema: { projectId: z.string() }
		},
		async ({ projectId }) => {
			try {
				return text((await api.list(projectId)).map(label));
			} catch (e) {
				return toolError(e);
			}
		}
	);

	server.registerTool(
		`create_${kind}`,
		{
			title: `Create a ${kind}`,
			description: `Create a ${kind} in a project. If one with this name already exists it is returned (and recoloured if a colour is given).`,
			inputSchema: { projectId: z.string(), name: z.string(), color: colorSchema.optional() }
		},
		async ({ projectId, name, color }) => {
			try {
				return text(label(await api.create(projectId, { name, color })));
			} catch (e) {
				return toolError(e);
			}
		}
	);

	server.registerTool(
		`update_${kind}`,
		{
			title: `Rename or recolour a ${kind}`,
			description: `Rename and/or recolour a ${kind}. Accepts the ${kind}'s id or current name.`,
			inputSchema: {
				projectId: z.string(),
				id: z.string().describe(`The ${kind}'s id or current name`),
				name: z.string().optional().describe('New name'),
				color: colorSchema.optional()
			}
		},
		async ({ projectId, id: ref, name, color }) => {
			try {
				if (name === undefined && color === undefined) throw new Error('Nothing to update');
				const id = await resolve(projectId, ref);
				return text(label(await api.update(projectId, id, { name, color })));
			} catch (e) {
				return toolError(e);
			}
		}
	);

	server.registerTool(
		`delete_${kind}`,
		{
			title: `Delete a ${kind}`,
			description:
				`Permanently delete a ${kind} from the project. It is removed from every task that uses it. ` +
				(kind === 'tag' ? 'To take a tag off a single task instead, use update_task with removeTags.' : 'To clear one task\'s category instead, use update_task with category: null.'),
			inputSchema: { projectId: z.string(), id: z.string().describe(`The ${kind}'s id or name`) }
		},
		async ({ projectId, id: ref }) => {
			try {
				const id = await resolve(projectId, ref);
				await api.remove(projectId, id);
				return text({ deleted: { [idKey]: id } });
			} catch (e) {
				return toolError(e);
			}
		}
	);
}

const transport = new StdioServerTransport();
await server.connect(transport);
