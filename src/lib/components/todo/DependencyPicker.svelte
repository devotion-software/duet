<script lang="ts">
	import { browser } from '$app/env';
	import Modal from '#lib/components/ui/Modal.svelte';
	import Icon from '#lib/components/ui/Icon.svelte';
	import Spinner from '#lib/components/ui/Spinner.svelte';
	import TitleText from '#lib/components/ui/TitleText.svelte';
	import ProjectIcon from '#lib/components/ProjectIcon.svelte';
	import { buildChildren, flattenTree } from '#lib/todoTree';
	import { groupTodos, parseView, viewComparator, type TodoGroup } from '#lib/todoView';
	import {
		hydrateTodo,
		taskStatus,
		TASK_STATUS_META,
		type Category,
		type Member,
		type ProjectChoice,
		type Tag,
		type Todo
	} from '#lib/types';

	/** What's needed to list a project's tasks the way its own page does. */
	interface ProjectData {
		tasks: Todo[];
		categories: Category[];
		tags: Tag[];
		members: Member[];
	}

	interface Props {
		open: boolean;
		/** The task that will wait on the one picked. */
		todo: Todo;
		/** Projects to choose from, in sidebar order, the task's own included. */
		projects: ProjectChoice[];
		/** The task's own project, live, so it needn't be fetched. */
		current: ProjectData;
		/** Tasks in the task's own project that already wait on it, directly or through others. */
		dependents: Set<string>;
		onpick: (id: string) => void;
	}
	let { open = $bindable(), todo, projects, current, dependents, onpick }: Props = $props();

	// ── Step 1: the project ──
	let projectId = $state<string | null>(null);
	let query = $state('');
	let searchEl = $state<HTMLInputElement | null>(null);
	// Fetched per opening, so a reopened picker never shows stale tasks.
	let loaded = $state<Record<string, ProjectData>>({});
	let loading = $state(false);
	let loadError = $state<string | null>(null);

	$effect(() => {
		if (!open) return;
		projectId = null;
		query = '';
		loaded = {};
		loadError = null;
	});

	// Focus the search box on each step, once it's rendered.
	$effect(() => {
		void projectId;
		if (open && searchEl) searchEl.focus();
	});

	const q = $derived(query.trim().toLowerCase());

	// This project first, then the rest in sidebar order under their folders.
	const projectGroups = $derived.by(() => {
		const OWN = 'This project';
		const byLabel = new Map<string, ProjectChoice[]>();
		for (const p of projects) {
			if (q && !p.name.toLowerCase().includes(q)) continue;
			const label = p.id === todo.projectId ? OWN : (p.group ?? 'Other projects');
			byLabel.set(label, [...(byLabel.get(label) ?? []), p]);
		}
		return [...byLabel]
			.map(([label, list]) => ({ label, projects: list }))
			.sort((a, b) => Number(b.label === OWN) - Number(a.label === OWN));
	});

	async function chooseProject(id: string) {
		projectId = id;
		query = '';
		active = 0;
		if (id === todo.projectId || loaded[id]) return;
		loading = true;
		loadError = null;
		try {
			const get = async (path: string) => {
				const res = await fetch(`/api/projects/${id}/${path}`);
				if (!res.ok) throw new Error(String(res.status));
				return res.json();
			};
			const [t, c, g, m] = await Promise.all([get('todos'), get('categories'), get('tags'), get('members')]);
			loaded[id] = {
				tasks: (t.todos as Record<string, unknown>[]).map(hydrateTodo),
				categories: c.categories,
				tags: g.tags,
				members: m.members
			};
		} catch {
			loadError = "Couldn't load that project's tasks.";
		} finally {
			loading = false;
		}
	}
	function back() {
		projectId = null;
		query = '';
		active = 0;
	}

	// ── Step 2: the task ──
	const project = $derived(projects.find((p) => p.id === projectId));
	const data = $derived(projectId === todo.projectId ? current : projectId ? loaded[projectId] : undefined);
	// The chosen project's list view (sort and grouping) as last used in this browser.
	const view = $derived(
		projectId ? parseView(browser ? localStorage.getItem(`duet:view:${projectId}`) : null) : null
	);

	function matches(t: Todo): boolean {
		if (!q) return true;
		return (
			t.title.toLowerCase().includes(q) ||
			!!t.category?.name.toLowerCase().includes(q) ||
			t.tags.some((tag) => tag.name.toLowerCase().includes(q)) ||
			TASK_STATUS_META[taskStatus(t)].label.toLowerCase().includes(q)
		);
	}

	/** Why a task can't be picked, or null if it can. */
	function unavailable(t: Todo): string | null {
		if (todo.dependsOnIds.includes(t.id)) return 'Already waiting on it';
		if (dependents.has(t.id) || t.dependsOnIds.includes(todo.id)) return 'Waits on this task';
		return null;
	}

	// Open tasks in the project's own order (subtasks after their parent), then grouped
	// the way its list is. Grouping is by each task's own fields, subtasks included.
	const taskGroups = $derived.by((): TodoGroup[] => {
		if (!data || !view) return [];
		const cmp = viewComparator(view.sort, view.reverse);
		const children = new Map([...buildChildren(data.tasks)].map(([k, list]) => [k, [...list].sort(cmp)]));
		const ordered = flattenTree(children.get(null) ?? [], children)
			.map((r) => r.todo)
			.filter((t) => !t.completed && t.id !== todo.id && matches(t));
		return groupTodos(ordered, view.group, data);
	});
	const titles = $derived(new Map((data?.tasks ?? []).map((t) => [t.id, t.title])));
	// A task with several tags shows under each; keyboard moves through the distinct ones.
	const pickable = $derived([
		...new Set(taskGroups.flatMap((g) => g.todos).filter((t) => !unavailable(t)).map((t) => t.id))
	]);
	let active = $state(0);
	const activeId = $derived(pickable[Math.min(active, pickable.length - 1)] ?? null);
	$effect(() => {
		void q;
		active = 0;
	});

	function pick(id: string) {
		onpick(id);
		open = false;
	}

	function onkeydown(e: KeyboardEvent) {
		if (!projectId) {
			if (e.key === 'Enter') {
				const first = projectGroups[0]?.projects[0];
				if (first) {
					e.preventDefault();
					chooseProject(first.id);
				}
			}
			return;
		}
		if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
			e.preventDefault();
			const n = pickable.length;
			if (n) active = (Math.min(active, n - 1) + (e.key === 'ArrowDown' ? 1 : n - 1)) % n;
		} else if (e.key === 'Enter' && activeId) {
			e.preventDefault();
			pick(activeId);
		} else if (e.key === 'Backspace' && !query) {
			e.preventDefault();
			back();
		}
	}
	$effect(() => {
		if (activeId) document.getElementById(`dep-pick-${activeId}`)?.scrollIntoView({ block: 'nearest' });
	});
</script>

<Modal
	bind:open
	size="lg"
	title="Add a task this waits on"
	subtitle={projectId ? 'Choose the task' : 'Choose the project it’s in'}
>
	<div class="picker">
		<div class="bar">
			{#if projectId && project}
				<button class="back" onclick={back} aria-label="Back to projects">
					<Icon name="chevron-left" size={15} />
				</button>
				<span class="crumb">
					<span class="crumb-icon"><ProjectIcon icon={project.icon} iconUrl={project.iconUrl} /></span>
					<span class="truncate">{project.name}</span>
				</span>
			{/if}
			<label class="search">
				<Icon name="search" size={14} />
				<input
					bind:this={searchEl}
					bind:value={query}
					{onkeydown}
					placeholder={projectId ? 'Search tasks, tags, categories…' : 'Search projects…'}
					aria-label={projectId ? 'Search tasks' : 'Search projects'}
				/>
			</label>
		</div>

		<div class="results">
			{#if !projectId}
				{#each projectGroups as group (group.label)}
					<p class="group-label">{group.label}</p>
					{#each group.projects as p (p.id)}
						<button class="project" onclick={() => chooseProject(p.id)}>
							<span class="p-icon"><ProjectIcon icon={p.icon} iconUrl={p.iconUrl} /></span>
							<span class="truncate">{p.name}</span>
							<Icon name="chevron-right" size={14} />
						</button>
					{/each}
				{:else}
					<p class="empty">No matching projects</p>
				{/each}
			{:else if loading}
				<p class="empty"><Spinner size={14} /> Loading tasks…</p>
			{:else if loadError}
				<p class="empty">{loadError}</p>
			{:else}
				{#each taskGroups as group (group.key)}
					{#if view?.group !== 'none'}
						<p class="group-label">
							{#if group.color}<span class="dot" style="--c: {group.color}"></span>{/if}
							<span class:muted={!group.key}>{group.label}</span>
							<span class="count">{group.todos.length}</span>
						</p>
					{/if}
					{#each group.todos as t (t.id)}
						{@const reason = unavailable(t)}
						{@const parent = t.parentId ? titles.get(t.parentId) : null}
						<button
							id={reason ? undefined : `dep-pick-${t.id}`}
							class="task"
							class:active={t.id === activeId}
							disabled={!!reason}
							title={reason ?? undefined}
							onclick={() => pick(t.id)}
							onmouseenter={() => {
								if (!reason) active = pickable.indexOf(t.id);
							}}
						>
							<span class="main">
								<span class="title"><TitleText text={t.title} /></span>
								{#if parent}
									<span class="parent truncate"><Icon name="corner-down-right" size={11} /> {parent}</span>
								{/if}
							</span>
							<span class="meta">
								{#if reason}
									<span class="reason">{reason}</span>
								{/if}
								<span class="status status-{taskStatus(t)}">{TASK_STATUS_META[taskStatus(t)].label}</span>
								{#if t.category}
									<span class="chip"><span class="dot" style="--c: {t.category.color}"></span>{t.category.name}</span>
								{/if}
								{#each t.tags as tag (tag.id)}
									<span class="tag" style="--c: {tag.color}">{tag.name}</span>
								{/each}
							</span>
						</button>
					{/each}
				{:else}
					<p class="empty">{q ? 'No matching open tasks' : 'No open tasks in this project'}</p>
				{/each}
			{/if}
		</div>
	</div>
</Modal>

<style>
	.picker {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
	}
	.bar {
		display: flex;
		align-items: center;
		gap: var(--space-2);
	}
	.back {
		display: inline-flex;
		padding: 6px;
		border-radius: var(--radius-sm);
		color: var(--text-subtle);
	}
	.back:hover {
		background: var(--surface-hover);
		color: var(--text);
	}
	.crumb {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		max-width: 40%;
		font-size: var(--text-sm);
		font-weight: var(--weight-medium);
	}
	.crumb-icon,
	.p-icon {
		display: inline-flex;
		width: 18px;
		height: 18px;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		font-size: 14px;
	}
	.crumb-icon :global(img),
	.p-icon :global(img) {
		width: 100%;
		height: 100%;
		border-radius: 4px;
		object-fit: cover;
	}
	.search {
		flex: 1;
		display: flex;
		align-items: center;
		gap: var(--space-2);
		padding: 0 var(--space-3);
		border: 1px solid var(--border);
		border-radius: var(--radius-md);
		background: var(--surface-inset);
		color: var(--text-subtle);
	}
	.search:focus-within {
		border-color: var(--accent);
	}
	.search input {
		flex: 1;
		min-width: 0;
		padding: var(--space-2) 0;
		background: none;
		border: none;
		outline: none;
		color: var(--text);
		font-size: var(--text-sm);
	}
	.results {
		display: flex;
		flex-direction: column;
		gap: 2px;
		max-height: min(60vh, 520px);
		overflow-y: auto;
		margin: 0 calc(-1 * var(--space-2));
		padding: 0 var(--space-2);
	}
	.group-label {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		margin: var(--space-3) 0 var(--space-1);
		padding: 0 var(--space-2);
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		color: var(--text-subtle);
		text-transform: uppercase;
		letter-spacing: 0.04em;
	}
	.group-label:first-child {
		margin-top: 0;
	}
	.group-label .muted {
		color: var(--text-faint);
	}
	.group-label .count {
		font-weight: var(--weight-medium);
		color: var(--text-faint);
	}
	.dot {
		width: 7px;
		height: 7px;
		border-radius: var(--radius-full);
		background: var(--c);
		flex-shrink: 0;
	}
	.project,
	.task {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		width: 100%;
		padding: var(--space-2);
		border-radius: var(--radius-md);
		text-align: left;
		font-size: var(--text-sm);
		color: var(--text);
	}
	.project:hover,
	.task.active {
		background: var(--surface-hover);
	}
	.project :global(svg:last-child) {
		margin-left: auto;
		color: var(--text-faint);
	}
	.task:disabled {
		cursor: default;
		opacity: 0.55;
	}
	.main {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 1px;
	}
	.title {
		overflow-wrap: anywhere;
	}
	.parent {
		display: flex;
		align-items: center;
		gap: 3px;
		font-size: var(--text-xs);
		color: var(--text-faint);
	}
	.meta {
		display: flex;
		align-items: center;
		justify-content: flex-end;
		flex-wrap: wrap;
		gap: 4px;
		max-width: 55%;
		font-size: 11px;
	}
	.status,
	.chip,
	.tag,
	.reason {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		padding: 1px 7px;
		border-radius: var(--radius-full);
		font-weight: var(--weight-medium);
		white-space: nowrap;
	}
	.status,
	.chip {
		background: var(--surface-inset);
		color: var(--text-muted);
	}
	.status-in_progress,
	.status-to_test {
		color: var(--accent-text);
		background: var(--accent-soft);
	}
	.status-on_hold {
		color: var(--text-subtle);
	}
	.tag {
		color: color-mix(in oklab, var(--c), var(--text) 25%);
		background: color-mix(in oklab, var(--c) 16%, var(--surface));
		border: 1px solid color-mix(in oklab, var(--c) 35%, transparent);
	}
	.reason {
		color: var(--text-faint);
		font-style: italic;
		padding-left: 0;
	}
	.empty {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-5) var(--space-2);
		color: var(--text-subtle);
		font-size: var(--text-sm);
	}
</style>
