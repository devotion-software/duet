import { relations } from 'drizzle-orm';
import {
	mysqlTable,
	varchar,
	text,
	timestamp,
	boolean,
	int,
	mysqlEnum,
	index,
	uniqueIndex,
	primaryKey,
	type AnyMySqlColumn
} from 'drizzle-orm/mysql-core';
import { user } from './auth.schema';

export const ROLES = ['owner', 'editor', 'viewer'] as const;
export type Role = (typeof ROLES)[number];

export const URGENCIES = ['low', 'medium', 'high', 'urgent'] as const;
export type Urgency = (typeof URGENCIES)[number];

export const SIZES = ['xs', 's', 'm', 'l', 'xl'] as const;
export type Size = (typeof SIZES)[number];

// Typeface a project owner can pick; themes the project's name and content. Stored as a
// free string: one of the built-in preset keywords (sans/serif/mono/rounded) or any custom
// font-family name (loaded from Google Fonts when it's one). See src/lib/font.ts.
export type ProjectFont = string;

// Lifecycle of a project; archived ones are tucked away in the sidebar.
export const PROJECT_STATUSES = ['not_started', 'in_progress', 'live', 'archived'] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

// Task details that can be shown in a row on the main list.
export const ROW_FIELDS = [
	'urgency',
	'subtasks',
	'category',
	'tags',
	'deadline',
	'size',
	'notes',
	'attachments',
	'excerpt',
	'assignee',
	'updates'
] as const;
export type RowField = (typeof ROW_FIELDS)[number];

const id = () => varchar('id', { length: 36 }).primaryKey();
const createdAt = () => timestamp('created_at', { fsp: 3 }).defaultNow().notNull();
const updatedAt = () =>
	timestamp('updated_at', { fsp: 3 })
		.defaultNow()
		.$onUpdate(() => new Date())
		.notNull();

// ─── Projects ─────────────────────────────────────────────────────────────
export const projects = mysqlTable(
	'projects',
	{
		id: id(),
		slug: varchar('slug', { length: 160 }).notNull(),
		name: varchar('name', { length: 160 }).notNull(),
		description: text('description'),
		// Accent colour as any CSS <color> (hex, rgb, hsl, named, oklch…); drives the
		// project's CSS theme via color-mix(). When accentGradient is set this holds the
		// gradient's representative solid colour, which all the derived tokens still use.
		color: varchar('color', { length: 64 }).notNull().default('#6366f1'),
		// Optional gradient accent (a CSS <image> like linear-gradient(…)). Shown on the
		// surfaces that can render an image (the icon tile); colour above stays the solid
		// fallback for text, rings and color-mix. Null means a plain solid accent.
		accentGradient: varchar('accent_gradient', { length: 255 }),
		icon: varchar('icon', { length: 16 }).notNull().default('📋'),
		// Storage key of an uploaded image/SVG icon; when set it's shown instead of `icon`.
		// Projects can share a key, so only delete the object once no project uses it.
		iconKey: varchar('icon_key', { length: 255 }),
		font: varchar('font', { length: 120 }).notNull().default('sans'),
		// Comma-separated RowFields hidden from task rows; stored as hidden so new fields show by default.
		hiddenFields: varchar('hidden_fields', { length: 255 }).notNull().default(''),
		// Max width of the task list in px; 0 lets it fill the window, null uses each
		// viewer's account default (user.defaultListWidth).
		listWidth: int('list_width'),
		// Whether the sidebar's open-task count includes subtasks, or only top-level tasks;
		// null uses each viewer's account default (user.defaultCountSubtasks).
		countSubtasks: boolean('count_subtasks'),
		// Optional http(s) URL returning JSON with a top-level `version` field, shown on the project.
		versionUrl: varchar('version_url', { length: 500 }),
		ownerId: varchar('owner_id', { length: 36 })
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		status: mysqlEnum('status', PROJECT_STATUSES).notNull().default('not_started'),
		createdAt: createdAt(),
		updatedAt: updatedAt()
	},
	(t) => [uniqueIndex('projects_slug_idx').on(t.slug), index('projects_owner_idx').on(t.ownerId)]
);

// Per-user folders for grouping projects in the sidebar.
export const projectFolders = mysqlTable(
	'project_folders',
	{
		id: id(),
		userId: varchar('user_id', { length: 36 })
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		name: varchar('name', { length: 80 }).notNull(),
		// Shares an ordering with the user's unfoldered projects (projectMembers.sortOrder).
		sortOrder: int('sort_order').notNull().default(0),
		collapsed: boolean('collapsed').notNull().default(false),
		createdAt: createdAt()
	},
	(t) => [index('project_folders_user_idx').on(t.userId)]
);

export const projectMembers = mysqlTable(
	'project_members',
	{
		id: id(),
		projectId: varchar('project_id', { length: 36 })
			.notNull()
			.references(() => projects.id, { onDelete: 'cascade' }),
		userId: varchar('user_id', { length: 36 })
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		role: mysqlEnum('role', ROLES).notNull().default('editor'),
		// Per-user ordering of their project list: within the folder if there is one,
		// otherwise among the user's top-level folders and projects.
		sortOrder: int('sort_order').notNull().default(0),
		// The member's own sidebar folder for this project, if any.
		folderId: varchar('folder_id', { length: 36 }).references(() => projectFolders.id, {
			onDelete: 'set null'
		}),
		createdAt: createdAt()
	},
	(t) => [
		uniqueIndex('project_members_unique').on(t.projectId, t.userId),
		index('project_members_user_idx').on(t.userId)
	]
);

export const projectInvites = mysqlTable(
	'project_invites',
	{
		id: id(),
		projectId: varchar('project_id', { length: 36 })
			.notNull()
			.references(() => projects.id, { onDelete: 'cascade' }),
		email: varchar('email', { length: 255 }).notNull(),
		role: mysqlEnum('role', ROLES).notNull().default('editor'),
		token: varchar('token', { length: 64 }).notNull(),
		invitedById: varchar('invited_by_id', { length: 36 })
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		createdAt: createdAt(),
		expiresAt: timestamp('expires_at', { fsp: 3 }).notNull()
	},
	(t) => [
		uniqueIndex('project_invites_token_idx').on(t.token),
		uniqueIndex('project_invites_unique').on(t.projectId, t.email)
	]
);

// ─── Taxonomy (per-project) ────────────────────────────────────────────────
export const categories = mysqlTable(
	'categories',
	{
		id: id(),
		projectId: varchar('project_id', { length: 36 })
			.notNull()
			.references(() => projects.id, { onDelete: 'cascade' }),
		name: varchar('name', { length: 80 }).notNull(),
		color: varchar('color', { length: 32 }).notNull().default('#64748b'),
		createdAt: createdAt()
	},
	(t) => [uniqueIndex('categories_unique').on(t.projectId, t.name)]
);

export const tags = mysqlTable(
	'tags',
	{
		id: id(),
		projectId: varchar('project_id', { length: 36 })
			.notNull()
			.references(() => projects.id, { onDelete: 'cascade' }),
		name: varchar('name', { length: 60 }).notNull(),
		color: varchar('color', { length: 32 }).notNull().default('#64748b'),
		createdAt: createdAt()
	},
	(t) => [uniqueIndex('tags_unique').on(t.projectId, t.name)]
);

// A saved sort/group/filter combination (see ViewState in #lib/todoView), so a
// project's task list can be returned to a particular arrangement later.
// Personal to the member who created it; not shared with the rest of the project.
export const savedViews = mysqlTable(
	'saved_views',
	{
		id: id(),
		projectId: varchar('project_id', { length: 36 })
			.notNull()
			.references(() => projects.id, { onDelete: 'cascade' }),
		userId: varchar('user_id', { length: 36 })
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		name: varchar('name', { length: 80 }).notNull(),
		// JSON-encoded ViewState; kept as a single blob since it's only ever read/written whole.
		config: text('config').notNull(),
		// A global view also shows up on every other project of the owner's; filter
		// values the target project doesn't recognize (a tag, a category…) are dropped.
		global: boolean('global').notNull().default(false),
		sortOrder: int('sort_order').notNull().default(0),
		createdAt: createdAt(),
		updatedAt: updatedAt()
	},
	(t) => [
		uniqueIndex('saved_views_unique').on(t.projectId, t.userId, t.name),
		index('saved_views_project_user_idx').on(t.projectId, t.userId)
	]
);

// ─── Todos ─────────────────────────────────────────────────────────────────
export const todos = mysqlTable(
	'todos',
	{
		id: id(),
		projectId: varchar('project_id', { length: 36 })
			.notNull()
			.references(() => projects.id, { onDelete: 'cascade' }),
		// Parent task for subtasks; nesting depth is unbounded. Deletes remove
		// descendants explicitly (deepest first) since InnoDB caps cascade depth.
		parentId: varchar('parent_id', { length: 36 }).references((): AnyMySqlColumn => todos.id, {
			onDelete: 'cascade'
		}),
		title: varchar('title', { length: 500 }).notNull(),
		description: text('description'),
		completed: boolean('completed').notNull().default(false),
		completedAt: timestamp('completed_at', { fsp: 3 }),
		// Closed without being done; only meaningful while `completed` is set.
		notDoing: boolean('not_doing').notNull().default(false),
		// Set while a task is being worked on; cleared when it's completed.
		startedAt: timestamp('started_at', { fsp: 3 }),
		// Set when work is done but awaiting testing; cleared when it's completed.
		testingAt: timestamp('testing_at', { fsp: 3 }),
		// Set while a task is paused (waiting on something outside the project); cleared
		// when it's completed or work resumes. Excludes in progress / to test.
		onHoldAt: timestamp('on_hold_at', { fsp: 3 }),
		// Last time an AI-agent (API-key) request changed this task; shown as a
		// badge in the task row. Never cleared, so it stays visible after the fact.
		aiTouchedAt: timestamp('ai_touched_at', { fsp: 3 }),
		categoryId: varchar('category_id', { length: 36 }).references(() => categories.id, {
			onDelete: 'set null'
		}),
		deadline: timestamp('deadline', { fsp: 3 }),
		urgency: mysqlEnum('urgency', URGENCIES),
		size: mysqlEnum('size', SIZES),
		// Larger sortOrder floats to the top; we insert new items above existing ones.
		sortOrder: int('sort_order').notNull().default(0),
		createdById: varchar('created_by_id', { length: 36 }).references(() => user.id, {
			onDelete: 'set null'
		}),
		// Soft delete: set on a task and the subtree deleted with it (sharing one
		// stamp, so a restore brings back exactly that batch). Deleted tasks are
		// hidden everywhere except the project's deleted-task list.
		deletedAt: timestamp('deleted_at', { fsp: 3 }),
		deletedById: varchar('deleted_by_id', { length: 36 }).references(() => user.id, {
			onDelete: 'set null'
		}),
		createdAt: createdAt(),
		updatedAt: updatedAt()
	},
	(t) => [
		index('todos_project_idx').on(t.projectId),
		index('todos_project_deleted_idx').on(t.projectId, t.deletedAt),
		index('todos_project_completed_idx').on(t.projectId, t.completed),
		index('todos_parent_idx').on(t.parentId)
	]
);

export const todoTags = mysqlTable(
	'todo_tags',
	{
		todoId: varchar('todo_id', { length: 36 })
			.notNull()
			.references(() => todos.id, { onDelete: 'cascade' }),
		tagId: varchar('tag_id', { length: 36 })
			.notNull()
			.references(() => tags.id, { onDelete: 'cascade' })
	},
	(t) => [primaryKey({ columns: [t.todoId, t.tagId] }), index('todo_tags_tag_idx').on(t.tagId)]
);

// The people (and the AI member) a task is assigned to; any number per task.
export const todoAssignees = mysqlTable(
	'todo_assignees',
	{
		todoId: varchar('todo_id', { length: 36 })
			.notNull()
			.references(() => todos.id, { onDelete: 'cascade' }),
		userId: varchar('user_id', { length: 36 })
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' })
	},
	(t) => [primaryKey({ columns: [t.todoId, t.userId] }), index('todo_assignees_user_idx').on(t.userId)]
);

// Who/what made a change: a human through the app, or an AI agent through an
// API-key-authenticated request (see server/request-context.ts).
export const EVENT_SOURCES = ['user', 'ai'] as const;
export type EventSource = (typeof EVENT_SOURCES)[number];

// Progress notes on a task, like comments: markdown text plus any attached media
// (attachments rows pointing here through updateId). Oldest first on the task.
export const todoUpdates = mysqlTable(
	'todo_updates',
	{
		id: id(),
		todoId: varchar('todo_id', { length: 36 })
			.notNull()
			.references(() => todos.id, { onDelete: 'cascade' }),
		authorId: varchar('author_id', { length: 36 }).references(() => user.id, { onDelete: 'set null' }),
		body: text('body'),
		source: mysqlEnum('source', EVENT_SOURCES).notNull().default('user'),
		createdAt: createdAt(),
		updatedAt: updatedAt()
	},
	(t) => [index('todo_updates_todo_idx').on(t.todoId, t.createdAt)]
);

export const attachments = mysqlTable(
	'attachments',
	{
		id: id(),
		todoId: varchar('todo_id', { length: 36 })
			.notNull()
			.references(() => todos.id, { onDelete: 'cascade' }),
		// Set when the file belongs to an update rather than to the task itself.
		updateId: varchar('update_id', { length: 36 }).references(() => todoUpdates.id, {
			onDelete: 'cascade'
		}),
		// Object storage key (R2 or local dev fallback). Column kept as 'url' for
		// migration-compatibility; it holds a storage key, not a public URL.
		key: varchar('url', { length: 1024 }).notNull(),
		name: varchar('name', { length: 255 }),
		mime: varchar('mime', { length: 120 }),
		size: int('size'),
		createdAt: createdAt()
	},
	(t) => [index('attachments_todo_idx').on(t.todoId), index('attachments_update_idx').on(t.updateId)]
);

// A task that can't start until other tasks, in this project or another, are closed
// (done or not doing). While any dependency is still open the task sits in its own "Waiting"
// section of the list rather than among the open tasks.
export const todoDependencies = mysqlTable(
	'todo_dependencies',
	{
		todoId: varchar('todo_id', { length: 36 })
			.notNull()
			.references(() => todos.id, { onDelete: 'cascade' }),
		dependsOnId: varchar('depends_on_id', { length: 36 })
			.notNull()
			.references((): AnyMySqlColumn => todos.id, { onDelete: 'cascade' }),
		createdAt: createdAt()
	},
	(t) => [
		primaryKey({ columns: [t.todoId, t.dependsOnId] }),
		index('todo_dependencies_depends_on_idx').on(t.dependsOnId)
	]
);

export const LINK_KINDS = ['url', 'task'] as const;
export type LinkKind = (typeof LINK_KINDS)[number];

export const todoLinks = mysqlTable(
	'todo_links',
	{
		id: id(),
		todoId: varchar('todo_id', { length: 36 })
			.notNull()
			.references(() => todos.id, { onDelete: 'cascade' }),
		kind: mysqlEnum('kind', LINK_KINDS).notNull(),
		// kind 'url': an external address and an optional display title.
		url: varchar('url', { length: 2048 }),
		title: varchar('title', { length: 255 }),
		// kind 'task': the referenced task, which may live in another project.
		linkedTodoId: varchar('linked_todo_id', { length: 36 }).references(
			(): AnyMySqlColumn => todos.id,
			{ onDelete: 'cascade' }
		),
		createdById: varchar('created_by_id', { length: 36 }).references(() => user.id, {
			onDelete: 'set null'
		}),
		createdAt: createdAt()
	},
	(t) => [
		index('todo_links_todo_idx').on(t.todoId),
		index('todo_links_linked_idx').on(t.linkedTodoId)
	]
);

// Edit history: one row per changed field. Values are stored as display text
// (names, not ids) so entries still read correctly after a tag or category is
// deleted. Rows written by the same request share a createdAt.
export const todoEvents = mysqlTable(
	'todo_events',
	{
		id: id(),
		todoId: varchar('todo_id', { length: 36 })
			.notNull()
			.references(() => todos.id, { onDelete: 'cascade' }),
		actorId: varchar('actor_id', { length: 36 }).references(() => user.id, {
			onDelete: 'set null'
		}),
		// A TodoField from server/history.ts.
		field: varchar('field', { length: 32 }).notNull(),
		fromValue: text('from_value'),
		toValue: text('to_value'),
		source: mysqlEnum('source', EVENT_SOURCES).notNull().default('user'),
		createdAt: createdAt()
	},
	(t) => [index('todo_events_todo_idx').on(t.todoId, t.createdAt)]
);

// ─── Secrets (per-project) ─────────────────────────────────────────────────
// API keys, passwords and the like. Values are AES-256-GCM encrypted at rest
// (see server/secrets.ts) and only decrypted when a member explicitly reveals one.
export const projectSecrets = mysqlTable(
	'project_secrets',
	{
		id: id(),
		projectId: varchar('project_id', { length: 36 })
			.notNull()
			.references(() => projects.id, { onDelete: 'cascade' }),
		name: varchar('name', { length: 120 }).notNull(),
		note: varchar('note', { length: 500 }),
		// "iv.tag.ciphertext", each base64url.
		value: text('value').notNull(),
		createdById: varchar('created_by_id', { length: 36 }).references(() => user.id, {
			onDelete: 'set null'
		}),
		createdAt: createdAt(),
		updatedAt: updatedAt()
	},
	(t) => [index('project_secrets_project_idx').on(t.projectId)]
);

// ─── Sentry ────────────────────────────────────────────────────────────────
// `integration`: an internal integration's token, which can also link tasks back to issues.
// `personal`: a user's own token, read-only.
export const SENTRY_CONNECTION_KINDS = ['integration', 'personal'] as const;
export type SentryConnectionKind = (typeof SENTRY_CONNECTION_KINDS)[number];

// A user's access to one Sentry organisation. The token is encrypted at rest and never
// sent to the browser (see server/sentryIssues.ts).
export const sentryConnections = mysqlTable(
	'sentry_connections',
	{
		id: id(),
		userId: varchar('user_id', { length: 36 })
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		orgSlug: varchar('org_slug', { length: 100 }).notNull(),
		kind: mysqlEnum('kind', SENTRY_CONNECTION_KINDS).notNull(),
		// "iv.tag.ciphertext", each base64url.
		token: text('token').notNull(),
		// The integration's installation in the organisation, set only when its token may
		// link tasks back to issues.
		installationId: varchar('installation_id', { length: 64 }),
		createdAt: createdAt(),
		updatedAt: updatedAt()
	},
	(t) => [uniqueIndex('sentry_connections_unique').on(t.userId, t.orgSlug)]
);

// Sentry projects whose issues show on a Duet project. A Duet project can have several, but
// each Sentry project belongs to one Duet project, so an issue always has one destination.
export const sentryProjectLinks = mysqlTable(
	'sentry_project_links',
	{
		id: id(),
		projectId: varchar('project_id', { length: 36 })
			.notNull()
			.references(() => projects.id, { onDelete: 'cascade' }),
		// Null once the connection is removed: the link stays, unavailable, until an owner
		// links the project again.
		connectionId: varchar('connection_id', { length: 36 }).references(() => sentryConnections.id, {
			onDelete: 'set null'
		}),
		orgSlug: varchar('org_slug', { length: 100 }).notNull(),
		sentryProjectId: varchar('sentry_project_id', { length: 32 }).notNull(),
		sentryProjectSlug: varchar('sentry_project_slug', { length: 100 }).notNull(),
		createdAt: createdAt()
	},
	(t) => [
		uniqueIndex('sentry_project_links_unique').on(t.sentryProjectId),
		index('sentry_project_links_project_idx').on(t.projectId)
	]
);

// The task made from each Sentry issue. One row per issue: it's repointed when a new task
// replaces one that was closed or deleted.
export const sentryIssueTasks = mysqlTable(
	'sentry_issue_tasks',
	{
		sentryIssueId: varchar('sentry_issue_id', { length: 32 }).primaryKey(),
		todoId: varchar('todo_id', { length: 36 })
			.notNull()
			.references(() => todos.id, { onDelete: 'cascade' }),
		createdAt: createdAt(),
		updatedAt: updatedAt()
	},
	(t) => [index('sentry_issue_tasks_todo_idx').on(t.todoId)]
);

// ─── Relations ─────────────────────────────────────────────────────────────
export const projectsRelations = relations(projects, ({ one, many }) => ({
	owner: one(user, { fields: [projects.ownerId], references: [user.id] }),
	members: many(projectMembers),
	todos: many(todos),
	categories: many(categories),
	tags: many(tags),
	invites: many(projectInvites),
	savedViews: many(savedViews)
}));

export const savedViewsRelations = relations(savedViews, ({ one }) => ({
	project: one(projects, { fields: [savedViews.projectId], references: [projects.id] }),
	user: one(user, { fields: [savedViews.userId], references: [user.id] })
}));

export const projectMembersRelations = relations(projectMembers, ({ one }) => ({
	project: one(projects, { fields: [projectMembers.projectId], references: [projects.id] }),
	user: one(user, { fields: [projectMembers.userId], references: [user.id] }),
	folder: one(projectFolders, { fields: [projectMembers.folderId], references: [projectFolders.id] })
}));

export const projectFoldersRelations = relations(projectFolders, ({ one, many }) => ({
	user: one(user, { fields: [projectFolders.userId], references: [user.id] }),
	members: many(projectMembers)
}));

export const categoriesRelations = relations(categories, ({ one, many }) => ({
	project: one(projects, { fields: [categories.projectId], references: [projects.id] }),
	todos: many(todos)
}));

export const tagsRelations = relations(tags, ({ one, many }) => ({
	project: one(projects, { fields: [tags.projectId], references: [projects.id] }),
	todoTags: many(todoTags)
}));

export const todosRelations = relations(todos, ({ one, many }) => ({
	project: one(projects, { fields: [todos.projectId], references: [projects.id] }),
	category: one(categories, { fields: [todos.categoryId], references: [categories.id] }),
	parent: one(todos, { fields: [todos.parentId], references: [todos.id], relationName: 'subtasks' }),
	subtasks: many(todos, { relationName: 'subtasks' }),
	todoTags: many(todoTags),
	todoAssignees: many(todoAssignees),
	attachments: many(attachments),
	events: many(todoEvents),
	updates: many(todoUpdates),
	links: many(todoLinks, { relationName: 'todoLinks' }),
	linkedBy: many(todoLinks, { relationName: 'linkedTodo' })
}));

export const todoLinksRelations = relations(todoLinks, ({ one }) => ({
	todo: one(todos, { fields: [todoLinks.todoId], references: [todos.id], relationName: 'todoLinks' }),
	linkedTodo: one(todos, {
		fields: [todoLinks.linkedTodoId],
		references: [todos.id],
		relationName: 'linkedTodo'
	})
}));

export const todoEventsRelations = relations(todoEvents, ({ one }) => ({
	todo: one(todos, { fields: [todoEvents.todoId], references: [todos.id] }),
	actor: one(user, { fields: [todoEvents.actorId], references: [user.id] })
}));

export const todoTagsRelations = relations(todoTags, ({ one }) => ({
	todo: one(todos, { fields: [todoTags.todoId], references: [todos.id] }),
	tag: one(tags, { fields: [todoTags.tagId], references: [tags.id] })
}));

export const todoAssigneesRelations = relations(todoAssignees, ({ one }) => ({
	todo: one(todos, { fields: [todoAssignees.todoId], references: [todos.id] }),
	user: one(user, { fields: [todoAssignees.userId], references: [user.id] })
}));

export const attachmentsRelations = relations(attachments, ({ one }) => ({
	todo: one(todos, { fields: [attachments.todoId], references: [todos.id] })
}));
