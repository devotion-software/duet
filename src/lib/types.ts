export type Role = 'owner' | 'editor' | 'viewer';
export type Urgency = 'low' | 'medium' | 'high' | 'urgent';
export type Size = 'xs' | 's' | 'm' | 'l' | 'xl';
/** The single, app-wide surface treatment (set in Appearance settings). */
export type AppStyle = 'soft' | 'solid' | 'outline' | 'glass';
export const APP_STYLES: AppStyle[] = ['soft', 'solid', 'outline', 'glass'];
/** A project's chosen typeface: a preset keyword or any custom font-family name. */
export type ProjectFont = string;
export type ProjectStatus = 'not_started' | 'in_progress' | 'live' | 'archived';
export type RowField =
	| 'urgency'
	| 'subtasks'
	| 'category'
	| 'tags'
	| 'deadline'
	| 'size'
	| 'notes'
	| 'attachments'
	| 'excerpt'
	| 'assignee'
	| 'updates';

export const URGENCIES: Urgency[] = ['low', 'medium', 'high', 'urgent'];
export const SIZES: Size[] = ['xs', 's', 'm', 'l', 'xl'];

/** Project lifecycle statuses, in picker order. */
export const PROJECT_STATUSES: { value: ProjectStatus; label: string }[] = [
	{ value: 'not_started', label: 'Not started' },
	{ value: 'in_progress', label: 'In progress' },
	{ value: 'live', label: 'Live' },
	{ value: 'archived', label: 'Archived' }
];

/** Task details a project can show or hide on list rows, in settings order. */
export const ROW_FIELD_LABELS: Record<RowField, string> = {
	urgency: 'Urgency',
	subtasks: 'Subtask progress',
	category: 'Category',
	tags: 'Tags',
	deadline: 'Deadline',
	size: 'Size',
	notes: 'Notes icon',
	attachments: 'Image count',
	excerpt: 'Notes preview',
	assignee: 'Assignee',
	updates: 'Update count'
};
export const ROW_FIELDS = Object.keys(ROW_FIELD_LABELS) as RowField[];

export const ROLE_LABELS: Record<Role, string> = {
	owner: 'Owner',
	editor: 'Editor',
	viewer: 'Viewer'
};
export const ROLE_DESCRIPTIONS: Record<Role, string> = {
	owner: 'Full control — manage members, settings and delete the project.',
	editor: 'Add, edit and complete tasks.',
	viewer: 'View tasks only.'
};

export interface Tag {
	id: string;
	name: string;
	color: string;
}
export interface Category {
	id: string;
	name: string;
	color: string;
}
/** A saved sort/group/filter combination; `config` is JSON-encoded ViewState. */
export interface SavedView {
	id: string;
	name: string;
	config: string;
	/** Shows up on every project of the owner's, not just the one it was saved from. */
	global: boolean;
}
/** A lightweight, cross-project todo reference, for the "link a task" picker. */
export interface TodoRef {
	id: string;
	title: string;
	completed: boolean;
	projectId: string;
	projectSlug: string;
	projectName: string;
}
export interface Member {
	userId: string;
	name: string;
	email: string;
	image: string | null;
	role: Role;
	/** True for the single, shared "AI" pseudo-member a project can add so tasks can be assigned to it. */
	isAi: boolean;
}
export interface Attachment {
	id: string;
	name: string | null;
	mime: string | null;
	size: number | null;
	url: string;
}

export type LinkKind = 'url' | 'task';
export interface TodoLink {
	id: string;
	kind: LinkKind;
	/** kind 'url' only. */
	url: string | null;
	/** kind 'url' only; a custom display title. */
	title: string | null;
	/** kind 'task' only; null if the referenced task no longer exists. */
	linkedTodo: {
		id: string;
		title: string;
		completed: boolean;
		deletedAt: Date | null;
		projectId: string;
		projectSlug: string;
		projectName: string;
	} | null;
}

/** A task in another project that a task waits on. */
export interface ExternalDependency extends TodoRef {
	status: TaskStatus;
}

/** A project a task can be moved to; `group` is its sidebar folder, if any. */
export interface MoveTarget {
	id: string;
	name: string;
	group?: string;
}

/** A project to choose a task from, e.g. for a dependency. */
export interface ProjectChoice extends MoveTarget {
	icon: string;
	iconUrl: string | null;
}

export interface Todo {
	id: string;
	projectId: string;
	/** Parent task when this is a subtask; nesting can go arbitrarily deep. */
	parentId: string | null;
	title: string;
	description: string | null;
	completed: boolean;
	completedAt: Date | null;
	/** Closed without being done; always paired with `completed`. */
	notDoing: boolean;
	/** Set while the task is being worked on; cleared on completion. */
	startedAt: Date | null;
	/** Set when work is done but awaiting testing; cleared on completion. */
	testingAt: Date | null;
	/** Set while the task is paused; cleared on completion or when work resumes. */
	onHoldAt: Date | null;
	/** Last time an AI-agent (API key) request changed this task. Never cleared. */
	aiTouchedAt: Date | null;
	deadline: Date | null;
	urgency: Urgency | null;
	size: Size | null;
	sortOrder: number;
	categoryId: string | null;
	category: Category | null;
	assigneeIds: string[];
	/** AI first, then people by name. */
	assignees: { id: string; name: string; image: string | null; isAi: boolean }[];
	createdAt: Date;
	updatedAt: Date;
	tags: Tag[];
	attachments: Attachment[];
	links: TodoLink[];
	/** Tasks (in this project or another) that must be closed before this one can start. */
	dependsOnIds: string[];
	/** The entries of `dependsOnIds` that live in another project, with what's needed to show them. */
	externalDependencies: ExternalDependency[];
	/** How many updates (progress comments) have been posted on the task. */
	updateCount: number;
}

/** A progress note on a task, like a comment, with any media posted alongside it. */
export interface TodoUpdate {
	id: string;
	/** Markdown; null when the update is only files. */
	body: string | null;
	author: { id: string; name: string; email: string; image: string | null } | null;
	/** Posted by a person in the app, or by an AI agent through the API. */
	source: 'user' | 'ai';
	createdAt: Date;
	updatedAt: Date;
	attachments: Attachment[];
}

/** Where a task stands, as recorded in its history. */
export type TaskStatus = 'open' | 'in_progress' | 'to_test' | 'on_hold' | 'done' | 'not_doing';

/** What a history entry changed; `tag`/`image`/`link` entries are one add or removal each. */
export type TodoField =
	| 'created'
	| 'title'
	| 'description'
	| 'status'
	| 'parent'
	| 'category'
	| 'assignee'
	| 'deadline'
	| 'urgency'
	| 'size'
	| 'tag'
	| 'image'
	| 'link'
	| 'dependency'
	| 'project'
	| 'update'
	| 'deleted'
	| 'restored';

/** One recorded change. Values are display text; null means unset (or, for tag/image, absent). */
export interface TodoEvent {
	id: string;
	field: TodoField;
	from: string | null;
	to: string | null;
	actor: { id: string; name: string; email: string; image: string | null } | null;
	source: 'user' | 'ai';
	createdAt: Date;
}

/** Normalise a todo coming from JSON (string dates) into Date objects. */
export function hydrateTodo(raw: Record<string, unknown>): Todo {
	const d = (v: unknown): Date | null => (v ? new Date(v as string) : null);
	return {
		...(raw as unknown as Todo),
		parentId: (raw.parentId as string | null) ?? null,
		completedAt: d(raw.completedAt),
		notDoing: !!raw.notDoing,
		startedAt: d(raw.startedAt),
		testingAt: d(raw.testingAt),
		onHoldAt: d(raw.onHoldAt),
		aiTouchedAt: d(raw.aiTouchedAt),
		deadline: d(raw.deadline),
		createdAt: d(raw.createdAt) ?? new Date(),
		updatedAt: d(raw.updatedAt) ?? new Date(),
		dependsOnIds: (raw.dependsOnIds as string[] | undefined) ?? [],
		externalDependencies: (raw.externalDependencies as ExternalDependency[] | undefined) ?? [],
		updateCount: Number(raw.updateCount ?? 0),
		links: ((raw.links as TodoLink[] | undefined) ?? []).map((l) => ({
			...l,
			linkedTodo: l.linkedTodo ? { ...l.linkedTodo, deletedAt: d(l.linkedTodo.deletedAt) } : null
		}))
	};
}

export function isInProgress(t: Todo): boolean {
	return !!t.startedAt && !t.completed;
}

export function isToTest(t: Todo): boolean {
	return !!t.testingAt && !t.completed;
}

export function isOnHold(t: Todo): boolean {
	return !!t.onHoldAt && !t.completed;
}

/**
 * How many tasks `t` is still waiting on: its dependencies that aren't closed yet.
 * `byId` holds the project's live tasks; ones in other projects come from the task itself.
 * A dependency found in neither (deleted) doesn't block.
 */
export function openDependencyCount(t: Todo, byId: Map<string, Todo>): number {
	if (t.completed || !t.dependsOnIds.length) return 0;
	const external = new Map(t.externalDependencies.map((d) => [d.id, d]));
	return t.dependsOnIds.filter((id) => {
		const d = byId.get(id) ?? external.get(id);
		return !!d && !d.completed;
	}).length;
}

/** Where a task stands right now, derived from its fields. */
export function taskStatus(
	t: Pick<Todo, 'completed' | 'notDoing' | 'onHoldAt' | 'testingAt' | 'startedAt'>
): TaskStatus {
	if (t.completed) return t.notDoing ? 'not_doing' : 'done';
	if (t.onHoldAt) return 'on_hold';
	if (t.testingAt) return 'to_test';
	return t.startedAt ? 'in_progress' : 'open';
}

/** Display order: default, in progress, to test, on hold, done, not doing. */
export const TASK_STATUSES: TaskStatus[] = ['open', 'in_progress', 'to_test', 'on_hold', 'done', 'not_doing'];

export const TASK_STATUS_META: Record<TaskStatus, { label: string; rank: number }> = {
	open: { label: 'To do', rank: 0 },
	in_progress: { label: 'In progress', rank: 1 },
	to_test: { label: 'To test', rank: 2 },
	on_hold: { label: 'On hold', rank: 3 },
	done: { label: 'Done', rank: 4 },
	not_doing: { label: 'Not doing', rank: 5 }
};

export const URGENCY_META: Record<Urgency, { label: string; color: string; rank: number }> = {
	low: { label: 'Low', color: '#64748b', rank: 1 },
	medium: { label: 'Medium', color: '#0ea5e9', rank: 2 },
	high: { label: 'High', color: '#f59e0b', rank: 3 },
	urgent: { label: 'Urgent', color: '#ef4444', rank: 4 }
};

export const SIZE_META: Record<Size, { label: string; full: string }> = {
	xs: { label: 'XS', full: 'Extra small' },
	s: { label: 'S', full: 'Small' },
	m: { label: 'M', full: 'Medium' },
	l: { label: 'L', full: 'Large' },
	xl: { label: 'XL', full: 'Extra large' }
};
