<script lang="ts">
	import { fly, fade } from 'svelte/transition';
	import Icon from '#lib/components/ui/Icon.svelte';
	import Avatar from '#lib/components/ui/Avatar.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Select from '#lib/components/ui/Select.svelte';
	import DateField from '#lib/components/ui/DateField.svelte';
	import Spinner from '#lib/components/ui/Spinner.svelte';
	import ImageViewer from '#lib/components/ui/ImageViewer.svelte';
	import DocumentViewer from '#lib/components/ui/DocumentViewer.svelte';
	import Markdown from '#lib/components/Markdown.svelte';
	import TitleText from '#lib/components/ui/TitleText.svelte';
	import SubtaskAdd from '#lib/components/todo/SubtaskAdd.svelte';
	import TodoHistory from '#lib/components/todo/TodoHistory.svelte';
	import TodoUpdates from '#lib/components/todo/TodoUpdates.svelte';
	import DependencyPicker from '#lib/components/todo/DependencyPicker.svelte';
	import { toDateInput } from '#lib/date';
	import { Copied } from '#lib/copied.svelte';
	import { toasts } from '#lib/components/ui/toast.svelte';
	import { dialogOpen, isTyping } from '#lib/shortcuts';
	import {
		URGENCIES,
		SIZES,
		URGENCY_META,
		SIZE_META,
		isInProgress,
		isToTest,
		isOnHold,
		taskStatus,
		TASK_STATUS_META,
		type Todo,
		type Tag,
		type Category,
		type Member,
		type Attachment,
		type MoveTarget,
		type ProjectChoice,
		type TodoRef,
		type TaskStatus
	} from '#lib/types';
	import type { NewTodoInput } from '#lib/stores/todos.svelte';

	interface Props {
		todo: Todo;
		/** Project colour, so the panel matches its project. */
		accent: string;
		canEdit: boolean;
		members: Member[];
		categories: Category[];
		tags: Tag[];
		onUpdate: (patch: Partial<NewTodoInput>) => void;
		onToggle: (id: string) => void;
		onSetInProgress: (id: string, inProgress: boolean) => void;
		onSetTesting: (id: string, toTest: boolean) => void;
		onSetOnHold: (id: string, onHold: boolean) => void;
		onNotDoing: (id: string) => void;
		onDelete: (id: string) => void;
		/** Deleting via the keyboard shortcut always confirms, even if "don't ask again" is set. */
		onDeleteKeyboard?: () => void;
		onDuplicate?: (id: string) => void;
		onCopy: (todo: Todo) => Promise<boolean>;
		onClose: () => void;
		onCreateTag: (name: string) => Promise<Tag | null>;
		onCreateCategory: (name: string) => Promise<Category | null>;
		onAddAttachment: (file: File) => Promise<void>;
		onRemoveAttachment: (id: string) => void;
		onAddUrlLink: (url: string, title: string | null) => Promise<void>;
		onAddTaskLink: (linkedProjectId: string, linkedTodoId: string) => Promise<void>;
		onUpdateLink: (id: string, url: string, title: string | null) => Promise<void>;
		onRemoveLink: (id: string) => void;
		/** Parent chain, nearest first. */
		ancestors: Todo[];
		/** Direct subtasks, in display order. */
		subtasks: Todo[];
		/** Tasks this one may move under (excludes itself and its subtree). */
		parentOptions: { todo: Todo; depth: number }[];
		onOpenTask: (id: string) => void;
		/** Every task in the project, for picking what this one waits on. */
		projectTasks: Todo[];
		/** For the Updates feed: who's viewing, and whether they can delete others' updates. */
		currentUserId?: string;
		canManage?: boolean;
		/** The task after an update is posted, edited or deleted (its count changes). */
		onTodoChanged?: (raw: Record<string, unknown>) => void;
		clientId?: string;
		/** Name of the task's current project, for the move picker. */
		projectName?: string;
		/** Other projects the user can edit, to move this task to. */
		moveTargets?: MoveTarget[];
		/** Projects to pick a task this one waits on from, in sidebar order, this one included. */
		projects?: ProjectChoice[];
		onMoveToProject?: (target: MoveTarget) => void;
		onAddSubtask: (title: string) => Promise<unknown>;
		/** Focus the title field, cursor at the end, as soon as the panel opens. */
		focusTitle?: boolean;
		/** Step to the previous/next task in list order (↑ ↓ / k j). */
		onPrevTask?: () => void;
		onNextTask?: () => void;
	}
	let {
		todo,
		accent,
		canEdit,
		members,
		categories,
		tags,
		onUpdate,
		onToggle,
		onSetInProgress,
		onSetTesting,
		onSetOnHold,
		onNotDoing,
		onDelete,
		onDeleteKeyboard,
		onDuplicate,
		onCopy,
		onClose,
		onCreateTag,
		onCreateCategory,
		onAddAttachment,
		onRemoveAttachment,
		onAddUrlLink,
		onAddTaskLink,
		onUpdateLink,
		onRemoveLink,
		ancestors,
		subtasks,
		parentOptions,
		onOpenTask,
		projectTasks,
		projectName,
		currentUserId = '',
		canManage = false,
		onTodoChanged,
		clientId,
		moveTargets = [],
		projects = [],
		onMoveToProject,
		onAddSubtask,
		focusTitle = false,
		onPrevTask,
		onNextTask
	}: Props = $props();

	const inProgress = $derived(isInProgress(todo));
	const toTest = $derived(isToTest(todo));
	const onHold = $derived(isOnHold(todo));

	let taskOptions = $state<TodoRef[] | null>(null);
	let loadingTaskOptions = $state(false);
	// Completed/not-doing tasks are rarely what you want to link to, so they're
	// hidden by default — but still reachable via the checkbox below the picker.
	let includeCompletedInPicker = $state(false);
	async function loadTaskOptions() {
		if (taskOptions || loadingTaskOptions) return;
		loadingTaskOptions = true;
		try {
			const res = await fetch('/api/search/todos');
			const { todos: list } = await res.json();
			taskOptions = list as TodoRef[];
		} finally {
			loadingTaskOptions = false;
		}
	}

	// ── Dependencies: tasks this one waits on, in this project or another ──
	interface Dependency {
		id: string;
		title: string;
		completed: boolean;
		status: TaskStatus;
		/** Set when the task is in another project. */
		project: { slug: string; name: string } | null;
	}
	const tasksById = $derived(new Map(projectTasks.map((t) => [t.id, t])));
	const dependencies = $derived(
		todo.dependsOnIds.flatMap((id): Dependency[] => {
			const t = tasksById.get(id);
			if (t) return [{ id, title: t.title, completed: t.completed, status: taskStatus(t), project: null }];
			const e = todo.externalDependencies.find((d) => d.id === id);
			return e
				? [{ ...e, project: { slug: e.projectSlug, name: e.projectName } }]
				: [];
		})
	);
	const waitingOn = $derived(dependencies.filter((d) => !d.completed).length);
	// Tasks in this project that already wait on this one, directly or through others:
	// waiting on any of them would make the tasks wait on each other. The picker marks
	// them; the server also catches loops that run through other projects.
	const dependents = $derived.by(() => {
		const waitedOnBy = new Map<string, string[]>();
		for (const t of projectTasks)
			for (const d of t.dependsOnIds) waitedOnBy.set(d, [...(waitedOnBy.get(d) ?? []), t.id]);
		const found = new Set<string>();
		const stack = [todo.id];
		while (stack.length)
			for (const id of waitedOnBy.get(stack.pop()!) ?? [])
				if (!found.has(id)) {
					found.add(id);
					stack.push(id);
				}
		return found;
	});
	let pickingDependency = $state(false);
	function addDependency(id: string | null) {
		if (id) onUpdate({ dependsOnIds: [...todo.dependsOnIds, id] });
	}
	function removeDependency(id: string) {
		onUpdate({ dependsOnIds: todo.dependsOnIds.filter((d) => d !== id) });
	}

	const copied = new Copied<'head' | 'cta'>();
	async function copy(button: 'head' | 'cta') {
		if (await onCopy(todo)) copied.mark(button);
	}
	async function copyTitle() {
		await navigator.clipboard.writeText(todo.title);
		toasts.success('Title copied');
	}
	const subtasksDone = $derived(subtasks.filter((t) => t.completed).length);
	function optionLabel(t: Todo, depth: number) {
		const title = t.title.length > 60 ? `${t.title.slice(0, 59)}…` : t.title;
		return `${'\u00a0\u00a0\u00a0'.repeat(depth)}${depth ? '↳ ' : ''}${title}`;
	}

	// AI goes first in the assignee list, ahead of human members.
	const assigneeOptions = $derived([...members].sort((a, b) => Number(b.isAi) - Number(a.isAi)));

	let title = $state(todo.title);
	let description = $state(todo.description ?? '');
	let descMode = $state<'write' | 'preview'>('write');
	let titleEl = $state<HTMLTextAreaElement | undefined>();
	let panelEl = $state<HTMLElement | undefined>();

	// Keep the title textarea sized to its content (incl. programmatic changes).
	$effect(() => {
		void title;
		if (titleEl) {
			titleEl.style.height = 'auto';
			titleEl.style.height = `${titleEl.scrollHeight}px`;
		}
	});

	// Opened via keyboard: focus the title with the cursor at the end. Opened any
	// other way (click, switching tasks): focus the panel itself, so Tab starts
	// cycling through its fields right away instead of needing a mouse click first.
	$effect(() => {
		if (focusTitle && titleEl) {
			titleEl.focus();
			const end = titleEl.value.length;
			titleEl.setSelectionRange(end, end);
		} else {
			panelEl?.focus();
		}
	});
	let newTagName = $state('');

	// Re-seed editable fields when switching to a different todo.
	let lastId = $state(todo.id);
	$effect(() => {
		if (todo.id !== lastId) {
			lastId = todo.id;
			title = todo.title;
			description = todo.description ?? '';
			descMode = 'write';
		}
	});

	const selectedTagIds = $derived(new Set(todo.tags.map((t) => t.id)));

	function saveTitle() {
		const t = title.trim();
		if (t && t !== todo.title) onUpdate({ title: t });
		else title = todo.title;
	}
	function saveDescription() {
		if (description !== (todo.description ?? '')) onUpdate({ description });
	}
	function toggleTag(tagId: string) {
		const next = new Set(selectedTagIds);
		if (next.has(tagId)) next.delete(tagId);
		else next.add(tagId);
		onUpdate({ tagIds: [...next] });
	}
	async function addTag() {
		const name = newTagName.trim();
		if (!name) return;
		const tag = await onCreateTag(name);
		newTagName = '';
		if (tag) onUpdate({ tagIds: [...selectedTagIds, tag.id] });
	}
	const FOCUSABLE =
		'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), ' +
		'textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

	/** Jumps keyboard focus to a section identified by DOM id, landing on its first focusable control. */
	function focusSection(id: string) {
		const root = panelEl?.querySelector<HTMLElement>(`#${id}`);
		if (!root) return;
		const target = root.matches(FOCUSABLE) ? root : root.querySelector<HTMLElement>(FOCUSABLE);
		target?.focus();
		target?.scrollIntoView({ block: 'nearest' });
	}

	/** Keeps Tab cycling within the panel instead of escaping to the page behind it. */
	function trapTab(e: KeyboardEvent) {
		if (!panelEl) return;
		const items = [...panelEl.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
			(el) => el.offsetParent !== null
		);
		if (!items.length) return;
		const first = items[0];
		const last = items[items.length - 1];
		const active = document.activeElement;
		if (e.shiftKey && (active === first || active === panelEl)) {
			e.preventDefault();
			last.focus();
		} else if (!e.shiftKey && active === last) {
			e.preventDefault();
			first.focus();
		}
	}

	function onkeydown(e: KeyboardEvent) {
		// A dialog on top (e.g. delete confirmation) owns Escape.
		if (e.defaultPrevented || dialogOpen()) return;
		if (e.key === 'Tab') {
			trapTab(e);
			return;
		}
		if (e.key === 'Escape') {
			onClose();
			return;
		}
		if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
			e.preventDefault();
			// Blurring the focused field fires its onblur save before closing.
			(document.activeElement as HTMLElement | null)?.blur();
			onClose();
			return;
		}
		if (!e.metaKey && !e.ctrlKey && !e.altKey && !e.isComposing && !isTyping(e)) {
			switch (e.key) {
				case 'd':
					if (canEdit) {
						e.preventDefault();
						onToggle(todo.id);
					}
					return;
				case 'p':
					if (canEdit && !todo.completed) {
						e.preventDefault();
						onSetInProgress(todo.id, !inProgress);
					}
					return;
				case 't':
					if (canEdit && !todo.completed) {
						e.preventDefault();
						onSetTesting(todo.id, !toTest);
					}
					return;
				case 'h':
					if (canEdit && !todo.completed) {
						e.preventDefault();
						onSetOnHold(todo.id, !onHold);
					}
					return;
				case 'w':
					if (canEdit && !todo.completed) {
						e.preventDefault();
						onNotDoing(todo.id);
					}
					return;
				case 'D':
					if (canEdit && onDuplicate) {
						e.preventDefault();
						onDuplicate(todo.id);
					}
					return;
				case 'c':
					e.preventDefault();
					copyTitle();
					return;
				case 'C':
					e.preventDefault();
					copy('head');
					return;
				case 'Delete':
					if (canEdit) {
						e.preventDefault();
						if (onDeleteKeyboard) onDeleteKeyboard();
						else onDelete(todo.id);
					}
					return;
				case '1':
					e.preventDefault();
					titleEl?.focus();
					return;
				case '2':
					e.preventDefault();
					focusSection('jump-attachments');
					return;
				case '3':
					e.preventDefault();
					focusSection('jump-subtasks');
					return;
				case '4':
					e.preventDefault();
					focusSection('jump-links');
					return;
				case '5':
					e.preventDefault();
					focusSection('jump-notes');
					return;
				case '6':
					e.preventDefault();
					focusSection('jump-history');
					return;
				case '7':
					e.preventDefault();
					focusSection('jump-updates');
					return;
			}
		}

		if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing || (!onPrevTask && !onNextTask)) return;

		// Prev/next-task stepping only kicks in when focus isn't on a specific
		// field — i.e. right after opening the panel, before Tab has been used to
		// move into it — or when the caret in the title is already at its start/end
		// (so it doesn't eat ↑/↓ as a no-op cursor move while not actually editing
		// anything that would move). Once focus is on any real control (a meta
		// field, a status button, an action), arrows are left alone so they don't
		// hijack normal keyboard use of that control — that's what Tab is for.
		const typing = isTyping(e);
		const onTitleBoundary =
			!!titleEl &&
			e.target === titleEl &&
			((e.key === 'ArrowUp' && titleEl.selectionStart === 0 && titleEl.selectionEnd === 0) ||
				(e.key === 'ArrowDown' &&
					titleEl.selectionStart === titleEl.value.length &&
					titleEl.selectionEnd === titleEl.value.length));
		const neutral = !typing && (e.target === panelEl || e.target === document.body);
		if (!neutral && !onTitleBoundary) return;

		let dir = 0;
		if (e.key === 'ArrowDown') dir = 1;
		else if (e.key === 'ArrowUp') dir = -1;
		else if (neutral && e.key === 'j') dir = 1;
		else if (neutral && e.key === 'k') dir = -1;
		if (!dir) return;

		e.preventDefault();
		(document.activeElement as HTMLElement | null)?.blur();
		if (dir > 0) onNextTask?.();
		else onPrevTask?.();
	}

	// ── Attachments ──
	let uploading = $state(false);
	let viewing = $state<number | null>(null);
	let viewingDoc = $state<Attachment | null>(null);
	const imageAttachments = $derived(
		todo.attachments.filter((a) => a.mime?.startsWith('image/'))
	);
	const viewerImages = $derived(imageAttachments.map((a) => ({ src: a.url, name: a.name })));
	function viewerIndex(att: (typeof todo.attachments)[number]) {
		return imageAttachments.findIndex((a) => a.id === att.id);
	}
	let dragging = $state(false);
	let fileInput: HTMLInputElement | undefined = $state();

	async function uploadFiles(files: Iterable<File>) {
		const list = [...files];
		if (!list.length) return;
		uploading = true;
		for (const file of list) await onAddAttachment(file);
		uploading = false;
	}
	function onFileInput(e: Event) {
		const input = e.currentTarget as HTMLInputElement;
		if (input.files) uploadFiles(input.files);
		input.value = '';
	}
	function onDrop(e: DragEvent) {
		e.preventDefault();
		dragging = false;
		if (!canEdit) return;
		if (e.dataTransfer?.files) uploadFiles(e.dataTransfer.files);
	}
	// Files dropped anywhere on the page while the panel is open become attachments.
	// The Updates section (which sends them to its composer) and the attachments
	// dropzone handle their own drops first.
	let pageDragging = $state(false);
	let dragOverUpdates = $state(false);
	$effect(() => {
		if (!canEdit) return;
		let depth = 0;
		const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files');
		const reset = () => {
			depth = 0;
			pageDragging = false;
		};
		const enter = (e: DragEvent) => {
			if (!hasFiles(e)) return;
			depth++;
			pageDragging = true;
			dragOverUpdates = !!(e.target as Element | null)?.closest?.('#jump-updates');
		};
		const leave = (e: DragEvent) => {
			if (!hasFiles(e)) return;
			depth = Math.max(0, depth - 1);
			if (!depth) pageDragging = false;
		};
		const over = (e: DragEvent) => {
			if (!hasFiles(e)) return;
			e.preventDefault();
			if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
		};
		const drop = (e: DragEvent) => {
			if (!hasFiles(e) || e.defaultPrevented) return;
			e.preventDefault();
			uploadFiles(e.dataTransfer?.files ?? []);
		};
		window.addEventListener('dragenter', enter);
		window.addEventListener('dragleave', leave);
		window.addEventListener('dragover', over);
		window.addEventListener('drop', reset, true);
		window.addEventListener('drop', drop);
		return () => {
			window.removeEventListener('dragenter', enter);
			window.removeEventListener('dragleave', leave);
			window.removeEventListener('dragover', over);
			window.removeEventListener('drop', reset, true);
			window.removeEventListener('drop', drop);
			pageDragging = false;
		};
	});
	function onPaste(e: ClipboardEvent) {
		if (!canEdit || !e.clipboardData) return;
		const files = [...e.clipboardData.items]
			.filter((i) => i.kind === 'file')
			.map((i) => i.getAsFile())
			.filter((f): f is File => !!f);
		if (files.length) uploadFiles(files);
	}

	// ── Links ──
	let newLinkUrl = $state('');
	let addingUrlLink = $state(false);
	async function addUrlLink() {
		const url = newLinkUrl.trim();
		if (!url || addingUrlLink) return;
		addingUrlLink = true;
		try {
			await onAddUrlLink(url, null);
			newLinkUrl = '';
		} finally {
			addingUrlLink = false;
		}
	}

	let editingLinkId = $state<string | null>(null);
	let editLinkUrl = $state('');
	let editLinkTitle = $state('');
	function startEditLink(l: { id: string; url: string | null; title: string | null }) {
		editingLinkId = l.id;
		editLinkUrl = l.url ?? '';
		editLinkTitle = l.title ?? '';
	}
	function cancelEditLink() {
		editingLinkId = null;
	}
	async function saveEditLink() {
		const url = editLinkUrl.trim();
		if (!url || !editingLinkId) return;
		const id = editingLinkId;
		editingLinkId = null;
		await onUpdateLink(id, url, editLinkTitle.trim() || null);
	}

	const linkedTaskIds = $derived(
		new Set(todo.links.filter((l) => l.linkedTodo).map((l) => l.linkedTodo!.id))
	);
	const taskPickerOptions = $derived(
		(taskOptions ?? [])
			.filter(
				(t) =>
					t.id !== todo.id &&
					!linkedTaskIds.has(t.id) &&
					(includeCompletedInPicker || !t.completed)
			)
			// Current project's tasks first, then the rest grouped by project name.
			.sort((a, b) => {
				const aMine = a.projectId === todo.projectId;
				const bMine = b.projectId === todo.projectId;
				if (aMine !== bMine) return aMine ? -1 : 1;
				return a.projectName.localeCompare(b.projectName) || a.projectId.localeCompare(b.projectId);
			})
			.map((t) => ({
				value: `${t.projectId}:${t.id}`,
				label: t.title,
				group: t.projectId === todo.projectId ? 'This project' : t.projectName
			}))
	);
	async function pickTask(value: string | null) {
		if (!value) return;
		const [linkedProjectId, linkedTodoId] = value.split(':');
		await onAddTaskLink(linkedProjectId, linkedTodoId);
	}
	function taskLinkHref(l: NonNullable<(typeof todo.links)[number]['linkedTodo']>) {
		return `/app/${l.projectSlug}?task=${l.id}`;
	}
	function openTaskLink(e: MouseEvent, l: NonNullable<(typeof todo.links)[number]['linkedTodo']>) {
		if (l.projectId !== todo.projectId) return; // Let the anchor navigate normally.
		e.preventDefault();
		onOpenTask(l.id);
	}
</script>

<svelte:window on:keydown={onkeydown} />

<div class="panel-overlay" style="--accent: {accent}" transition:fade={{ duration: 150 }}>
	<button class="panel-scrim" aria-label="Close" onclick={onClose}></button>
	{#if pageDragging && !dragOverUpdates}
		<!-- Files can be dropped anywhere on the page, so the hint covers all of it. -->
		<div class="file-drop" aria-hidden="true" transition:fade={{ duration: 100 }}>
			<span class="file-drop-label"><Icon name="upload" size={16} /> Drop to attach to this task</span>
		</div>
	{/if}
	<aside
		class="panel"
		bind:this={panelEl}
		tabindex="-1"
		transition:fly={{ x: 420, duration: 240 }}
		aria-label="Task details"
		onpaste={onPaste}
	>
		<header class="panel-head project-surface">
			<div class="status">
				<button
					class="check"
					class:on={todo.completed}
					class:skipped={todo.notDoing}
					disabled={!canEdit}
					onclick={() => onToggle(todo.id)}
					aria-label="Toggle complete"
					title={todo.completed ? 'Reopen' : undefined}
				>
					{#if todo.notDoing}<Icon name="ban" size={13} />
					{:else if todo.completed}<Icon name="check" size={13} strokeWidth={3} />
					{:else}<Icon name="check-circle" size={13} />{/if}
					<span>{todo.notDoing ? 'Not doing' : todo.completed ? 'Completed' : 'Done'}</span>
				</button>
				{#if !todo.completed}
					<button
						class="check progress"
						class:on={inProgress}
						disabled={!canEdit}
						onclick={() => onSetInProgress(todo.id, !inProgress)}
						aria-pressed={inProgress}
						title={inProgress ? 'Stop progress' : 'Mark as in progress'}
					>
						<Icon name="clock" size={13} />
						<span>In progress</span>
					</button>
					<button
						class="check testing"
						class:on={toTest}
						disabled={!canEdit}
						onclick={() => onSetTesting(todo.id, !toTest)}
						aria-pressed={toTest}
						title={toTest ? 'Clear to test' : 'Mark ready for testing'}
					>
						<Icon name="eye" size={13} />
						<span>To test</span>
					</button>
					<button
						class="check hold"
						class:on={onHold}
						disabled={!canEdit}
						onclick={() => onSetOnHold(todo.id, !onHold)}
						aria-pressed={onHold}
						title={onHold ? 'Take off hold' : 'Put on hold'}
					>
						<Icon name="pause" size={13} />
						<span>On hold</span>
					</button>
					<button
						class="check"
						disabled={!canEdit}
						onclick={() => onNotDoing(todo.id)}
						title="Close without doing it"
					>
						<Icon name="ban" size={13} />
						<span>Not doing</span>
					</button>
				{/if}
			</div>
			<div class="head-actions">
				<button class="icon-act" title="Copy for AI" onclick={() => copy('head')}>
					<Icon name={copied.icon('head')} size={17} />
				</button>
				{#if canEdit}
					{#if onDuplicate}
						<button class="icon-act" title="Duplicate" onclick={() => onDuplicate(todo.id)}>
							<Icon name="files" size={17} />
						</button>
					{/if}
					<button class="icon-act danger" title="Delete" onclick={() => onDelete(todo.id)}>
						<Icon name="trash" size={17} />
					</button>
				{/if}
				<button class="icon-act" title="Close" onclick={onClose}>
					<Icon name="x" size={18} />
				</button>
			</div>
		</header>

		<div class="panel-body">
			{#if ancestors.length}
				<nav class="crumbs" aria-label="Parent tasks">
					{#each [...ancestors].reverse() as a, i (a.id)}
						{#if i}<Icon name="chevron-right" size={12} />{/if}
						<button class="crumb" class:done={a.completed} onclick={() => onOpenTask(a.id)}>
							<TitleText text={a.title} />
						</button>
					{/each}
				</nav>
			{/if}
			<div class="title-wrap">
				<textarea
					class="title-input"
					bind:this={titleEl}
					bind:value={title}
					onblur={saveTitle}
					rows="1"
					readonly={!canEdit}
					placeholder="Task title"
					maxlength="500"
				></textarea>
				{#if title.length > 400}
					<span class="char-count" class:limit={title.length >= 500}>{title.length}/500</span>
				{/if}
			</div>

			<!-- Attributes grid -->
			<div class="attrs">
				<label class="attr">
					<span class="attr-label"><Icon name="folder" size={14} /> Category</span>
					<Select
						size="sm"
						disabled={!canEdit}
						value={todo.categoryId ?? ''}
						placeholder="None"
						aria-label="Category"
						options={[{ value: '', label: 'None' }, ...categories.map((c) => ({ value: c.id, label: c.name }))]}
						onvalue={(v) => onUpdate({ categoryId: v || null })}
						creatable={canEdit}
						onCreate={async (name) => {
							const cat = await onCreateCategory(name);
							return cat ? { value: cat.id, label: cat.name } : null;
						}}
					/>
				</label>

				<label class="attr">
					<span class="attr-label"><Icon name="corner-down-right" size={14} /> Parent</span>
					<Select
						size="sm"
						disabled={!canEdit}
						value={todo.parentId ?? ''}
						placeholder="None (top level)"
						aria-label="Parent"
						options={[
							{ value: '', label: 'None (top level)' },
							...parentOptions.map(({ todo: t, depth }) => ({ value: t.id, label: optionLabel(t, depth) }))
						]}
						onvalue={(v) => onUpdate({ parentId: v || null })}
					/>
				</label>

				<label class="attr">
					<span class="attr-label"><Icon name="user" size={14} /> Assignee</span>
					<Select
						size="sm"
						disabled={!canEdit}
						value={todo.assigneeId ?? ''}
						placeholder="Unassigned"
						aria-label="Assignee"
						options={[
							{ value: '', label: 'Unassigned' },
							...assigneeOptions.map((m) => ({
								value: m.userId,
								label: m.name || m.email,
								icon: m.isAi ? 'sparkles' as const : undefined
							}))
						]}
						onvalue={(v) => onUpdate({ assigneeId: v || null })}
					/>
				</label>

				<label class="attr">
					<span class="attr-label"><Icon name="calendar" size={14} /> Deadline</span>
					<DateField
						size="sm"
						disabled={!canEdit}
						value={toDateInput(todo.deadline)}
						aria-label="Deadline"
						onvalue={(v: string | null) => onUpdate({ deadline: v })}
					/>
				</label>

				<label class="attr">
					<span class="attr-label"><Icon name="flag" size={14} /> Urgency</span>
					<Select
						size="sm"
						disabled={!canEdit}
						value={todo.urgency ?? ''}
						placeholder="None"
						aria-label="Urgency"
						options={[{ value: '', label: 'None' }, ...URGENCIES.map((u) => ({ value: u, label: URGENCY_META[u].label }))]}
						onvalue={(v) => onUpdate({ urgency: v || null })}
					/>
				</label>

				<label class="attr">
					<span class="attr-label"><Icon name="inbox" size={14} /> Size</span>
					<Select
						size="sm"
						disabled={!canEdit}
						value={todo.size ?? ''}
						placeholder="None"
						aria-label="Size"
						options={[{ value: '', label: 'None' }, ...SIZES.map((s) => ({ value: s, label: SIZE_META[s].full }))]}
						onvalue={(v) => onUpdate({ size: v || null })}
					/>
				</label>

				{#if canEdit && onMoveToProject && moveTargets.length}
					<label class="attr">
						<span class="attr-label"><Icon name="folder-input" size={14} /> Project</span>
						<Select
							size="sm"
							value={todo.projectId}
							aria-label="Move to project"
							options={[
								{ value: todo.projectId, label: projectName ?? 'This project' },
								...moveTargets.map((p) => ({ value: p.id, label: p.name, group: p.group }))
							]}
							onvalue={(v) => {
								const target = moveTargets.find((p) => p.id === v);
								if (target) onMoveToProject(target);
							}}
						/>
					</label>
				{/if}
			</div>

			<!-- Tags -->
			<div class="section">
				<span class="section-label"><Icon name="tag" size={14} /> Tags</span>
				<div class="tag-list">
					{#each tags as tag (tag.id)}
						<button
							class="tag-chip"
							class:on={selectedTagIds.has(tag.id)}
							style="--c: {tag.color}"
							disabled={!canEdit}
							onclick={() => toggleTag(tag.id)}
						>
							{tag.name}
						</button>
					{/each}
					{#if canEdit}
						<form
							class="add-inline"
							onsubmit={(e) => {
								e.preventDefault();
								addTag();
							}}
						>
							<input bind:value={newTagName} placeholder="+ tag" maxlength="60" />
						</form>
					{/if}
				</div>
			</div>

			<!-- Attachments -->
			<div class="section" id="jump-attachments">
				<div class="desc-head">
					<span class="section-label"><Icon name="image" size={14} /> Attachments</span>
					{#if canEdit && uploading}<Spinner size={13} />{/if}
				</div>

				{#if todo.attachments.length}
					<div class="img-grid">
						{#each todo.attachments as att (att.id)}
							{@const isImage = !!att.mime?.startsWith('image/')}
							{@const isVideo = !!att.mime?.startsWith('video/')}
							<div class="thumb">
								{#if isImage}
									<button
										class="thumb-open"
										onclick={() => (viewing = viewerIndex(att))}
										aria-label="View image"
									>
										<img src={att.url} alt={att.name ?? 'attachment'} loading="lazy" />
									</button>
								{:else if isVideo}
									<button
										class="thumb-open file video"
										onclick={() => (viewingDoc = att)}
										aria-label="Play video"
									>
										<Icon name="play" size={22} />
										<span class="file-name" title={att.name}>{att.name}</span>
									</button>
								{:else}
									<button class="thumb-open file" onclick={() => (viewingDoc = att)}>
										<Icon name="file" size={22} />
										<span class="file-name" title={att.name}>{att.name}</span>
									</button>
								{/if}
								{#if canEdit}
									<button
										class="thumb-del"
										onclick={() => onRemoveAttachment(att.id)}
										aria-label="Remove attachment"
									>
										<Icon name="x" size={12} />
									</button>
								{/if}
							</div>
						{/each}
					</div>
					<ImageViewer images={viewerImages} bind:index={viewing} />
					<DocumentViewer
						doc={viewingDoc && { src: viewingDoc.url, name: viewingDoc.name, mime: viewingDoc.mime }}
						onClose={() => (viewingDoc = null)}
					/>
				{/if}

				{#if canEdit}
					<div
						class="dropzone"
						class:dragging
						role="button"
						tabindex="0"
						onclick={() => fileInput?.click()}
						onkeydown={(e) => {
							if (e.key === 'Enter' || e.key === ' ') {
								e.preventDefault();
								fileInput?.click();
							}
						}}
						ondragover={(e) => {
							e.preventDefault();
							dragging = true;
						}}
						ondragleave={() => (dragging = false)}
						ondrop={onDrop}
					>
						<input
							bind:this={fileInput}
							type="file"
							multiple
							onchange={onFileInput}
							onclick={(e) => e.stopPropagation()}
							hidden
						/>
						<Icon name="upload" size={16} />
						<span>Drag &amp; drop, paste, or click to upload</span>
					</div>
				{/if}
			</div>

			<!-- Subtasks -->
			{#if subtasks.length || canEdit}
				<div class="section" id="jump-subtasks">
					<div class="desc-head">
						<span class="section-label"><Icon name="check-circle" size={14} /> Subtasks</span>
						{#if subtasks.length}
							<span class="sub-count">{subtasksDone}/{subtasks.length}</span>
						{/if}
					</div>
					{#if subtasks.length}
						<div class="sub-progress" aria-hidden="true">
							<span style="width: {(subtasksDone / subtasks.length) * 100}%"></span>
						</div>
					{/if}
					<ul class="sub-list">
						{#each subtasks as sub (sub.id)}
							<li class="sub" class:done={sub.completed}>
								<button
									class="sub-check"
									class:on={sub.completed}
									class:skipped={sub.notDoing}
									disabled={!canEdit}
									onclick={() => onToggle(sub.id)}
									aria-label={sub.completed ? 'Mark as not done' : 'Mark as done'}
									aria-pressed={sub.completed}
								>
									{#if sub.notDoing}<Icon name="x" size={9} strokeWidth={3} />
									{:else if sub.completed}<Icon name="check" size={10} strokeWidth={3} />{/if}
								</button>
								<button class="sub-title" onclick={() => onOpenTask(sub.id)}
									><TitleText text={sub.title} /></button
								>
								<Icon name="chevron-right" size={14} />
							</li>
						{/each}
					</ul>
					{#if canEdit}
						<SubtaskAdd onAdd={onAddSubtask} />
					{/if}
				</div>
			{/if}

			<!-- Dependencies -->
			{#if dependencies.length || canEdit}
				<div class="section" id="jump-dependencies">
					<div class="desc-head">
						<span class="section-label"><Icon name="lock" size={14} /> Waiting on</span>
						{#if dependencies.length}
							<span class="sub-count">
								{waitingOn ? `${waitingOn} open` : 'All closed'}
							</span>
						{/if}
					</div>
					{#if dependencies.length}
						<ul class="sub-list">
							{#each dependencies as dep (dep.id)}
								<li class="sub" class:done={dep.completed}>
									<span class="dep-status" class:closed={dep.completed}>
										{TASK_STATUS_META[dep.status].label}
									</span>
									{#if dep.project}
										<a class="sub-title" href="/app/{dep.project.slug}?task={dep.id}"
											><TitleText text={dep.title} /></a
										>
										<span class="link-project">{dep.project.name}</span>
									{:else}
										<button class="sub-title" onclick={() => onOpenTask(dep.id)}
											><TitleText text={dep.title} /></button
										>
									{/if}
									{#if canEdit}
										<button
											class="link-del"
											onclick={() => removeDependency(dep.id)}
											aria-label="Stop waiting on this task"
										>
											<Icon name="x" size={12} />
										</button>
									{/if}
								</li>
							{/each}
						</ul>
					{/if}
					{#if canEdit}
						<button class="dep-add" onclick={() => (pickingDependency = true)}>
							+ Add a task this waits on
						</button>
						<DependencyPicker
							bind:open={pickingDependency}
							{todo}
							{projects}
							current={{ tasks: projectTasks, categories, tags, members }}
							{dependents}
							onpick={addDependency}
						/>
					{/if}
				</div>
			{/if}

			<!-- Links -->
			<div class="section" id="jump-links">
				<span class="section-label"><Icon name="link" size={14} /> Links</span>

				{#if todo.links.length}
					<ul class="link-list">
						{#each todo.links as l (l.id)}
							<li class="link-item">
								{#if l.kind === 'url' && editingLinkId === l.id}
									<form
										class="link-edit"
										onsubmit={(e) => {
											e.preventDefault();
											saveEditLink();
										}}
									>
										<input bind:value={editLinkTitle} placeholder="Title (optional)" maxlength="255" />
										<input bind:value={editLinkUrl} placeholder="URL" required />
										<button type="submit" class="link-save" aria-label="Save link">
											<Icon name="check" size={13} strokeWidth={2.5} />
										</button>
										<button type="button" class="link-cancel" onclick={cancelEditLink} aria-label="Cancel">
											<Icon name="x" size={13} />
										</button>
									</form>
								{:else if l.kind === 'url'}
									<a class="link-open" href={l.url} target="_blank" rel="noopener noreferrer">
										<Icon name="external-link" size={14} />
										<span class="truncate">{l.title || l.url}</span>
									</a>
								{:else if l.linkedTodo && !l.linkedTodo.deletedAt}
									<a
										class="link-open"
										class:done={l.linkedTodo.completed}
										href={taskLinkHref(l.linkedTodo)}
										onclick={(e) => openTaskLink(e, l.linkedTodo!)}
									>
										<Icon name="corner-down-right" size={14} />
										<span class="truncate"><TitleText text={l.linkedTodo.title} /></span>
										{#if l.linkedTodo.projectId !== todo.projectId}
											<span class="link-project">{l.linkedTodo.projectName}</span>
										{/if}
									</a>
								{:else}
									<span class="link-open disabled">
										<Icon name="corner-down-right" size={14} />
										<span class="truncate">Task deleted</span>
									</span>
								{/if}
								{#if canEdit && editingLinkId !== l.id}
									{#if l.kind === 'url'}
										<button class="link-edit-btn" onclick={() => startEditLink(l)} aria-label="Edit link">
											<Icon name="pencil" size={12} />
										</button>
									{/if}
									<button class="link-del" onclick={() => onRemoveLink(l.id)} aria-label="Remove link">
										<Icon name="x" size={12} />
									</button>
								{/if}
							</li>
						{/each}
					</ul>
				{/if}

				{#if canEdit}
					<div class="link-add">
						<form
							class="add-inline link-url"
							onsubmit={(e) => {
								e.preventDefault();
								addUrlLink();
							}}
						>
							<input
								bind:value={newLinkUrl}
								placeholder="Paste a URL and press Enter"
								disabled={addingUrlLink}
							/>
						</form>
						<div class="link-task-picker" onfocusin={loadTaskOptions}>
							<Select
								size="sm"
								variant="ghost"
								value={null}
								momentary
								placeholder={loadingTaskOptions ? 'Loading tasks…' : '+ Link a task'}
								aria-label="Link a task"
								options={taskPickerOptions}
								onvalue={pickTask}
							>
								{#snippet panelHeader()}
									<label class="link-picker-filter">
										<input type="checkbox" bind:checked={includeCompletedInPicker} />
										Include done
									</label>
								{/snippet}
							</Select>
						</div>
					</div>
				{/if}
			</div>

			<!-- Description -->
			<div class="section" id="jump-notes">
				<div class="desc-head">
					<span class="section-label"><Icon name="clipboard" size={14} /> Notes</span>
					<div class="desc-tabs">
						<button class:on={descMode === 'write'} onclick={() => (descMode = 'write')}>Write</button>
						<button class:on={descMode === 'preview'} onclick={() => (descMode = 'preview')}>
							Preview
						</button>
					</div>
				</div>
				{#if descMode === 'write'}
					<textarea
						class="desc-input"
						bind:value={description}
						onblur={saveDescription}
						readonly={!canEdit}
						rows="8"
						placeholder="Add notes… markdown & ```code``` supported"
					></textarea>
				{:else}
					<div class="desc-preview">
						{#if description.trim()}
							<Markdown source={description} />
						{:else}
							<p class="empty-preview">Nothing to preview yet.</p>
						{/if}
					</div>
				{/if}
			</div>

			<TodoUpdates {todo} {canEdit} {canManage} {currentUserId} {onTodoChanged} {clientId} />

			<div id="jump-history"><TodoHistory {todo} /></div>

			<div class="foot-meta">
				{#if todo.assignee}
					<span class="fm"><Avatar name={todo.assignee.name} image={todo.assignee.image} isAi={todo.assignee.isAi} size={18} /> {todo.assignee.name}</span>
				{/if}
				<span class="fm">Created {todo.createdAt.toLocaleDateString()}</span>
			</div>

			<div class="copy-cta">
				<Button variant="subtle" icon={copied.icon('cta')} full onclick={() => copy('cta')}>
					Copy whole task for AI
				</Button>
			</div>
		</div>
	</aside>
</div>

<style>
	.panel-overlay {
		position: fixed;
		inset: 0;
		z-index: var(--z-modal);
		display: flex;
		justify-content: flex-end;
	}
	.panel-scrim {
		position: absolute;
		inset: 0;
		background: var(--overlay-bg);
		backdrop-filter: blur(2px);
		cursor: default;
	}
	.panel {
		position: relative;
		width: min(480px, 100vw);
		height: 100%;
		background: var(--surface);
		border-left: 1px solid var(--border);
		box-shadow: var(--shadow-xl);
		display: flex;
		flex-direction: column;
	}
	.file-drop {
		position: absolute;
		inset: 8px;
		z-index: 2;
		pointer-events: none;
		border: 2px dashed var(--accent);
		border-radius: var(--radius-lg);
		background: color-mix(in srgb, var(--accent) 6%, transparent);
		display: flex;
		align-items: flex-end;
		justify-content: center;
		padding-bottom: var(--space-6);
	}
	.file-drop-label {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-2) var(--space-4);
		border-radius: 999px;
		background: var(--accent);
		color: var(--accent-contrast, #fff);
		font-size: var(--text-sm);
		font-weight: 600;
		box-shadow: var(--shadow-lg);
	}
	.panel:focus {
		/* It's only ever focused programmatically, as a Tab anchor — never by the
		   user directly, so it doesn't need its own focus ring. */
		outline: none;
	}
	.panel-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: var(--space-2);
		padding: var(--space-4) var(--space-4);
		border-bottom: 1px solid var(--project-border, var(--border-subtle));
	}
	.check {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-2) var(--space-3);
		border: 1px solid var(--border-strong);
		border-radius: var(--radius-md);
		font-size: var(--text-sm);
		font-weight: var(--weight-medium);
		color: var(--text-muted);
	}
	.check.on {
		background: var(--accent);
		border-color: var(--accent);
		color: var(--accent-contrast);
	}
	.check.skipped {
		background: var(--surface-inset);
		border-color: var(--border-strong);
		color: var(--text-muted);
	}
	.check.progress.on,
	.check.testing.on,
	.check.hold.on {
		background: var(--accent-soft);
		color: var(--accent-text);
	}
	.status {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
	}
	.head-actions {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-1);
	}
	.icon-act {
		display: inline-flex;
		padding: 7px;
		border-radius: var(--radius-sm);
		color: var(--text-subtle);
		transition: all var(--transition-fast);
	}
	.icon-act:hover {
		background: var(--surface-hover);
		color: var(--text);
	}
	.icon-act.danger:hover {
		background: var(--danger-soft);
		color: var(--danger);
	}
	.panel-body {
		flex: 1;
		overflow-y: auto;
		padding: var(--space-5);
		display: flex;
		flex-direction: column;
		gap: var(--space-5);
	}
	.crumbs {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 2px;
		margin-bottom: calc(var(--space-4) * -1);
		color: var(--text-faint);
		font-size: var(--text-xs);
	}
	.crumb {
		max-width: 180px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		padding: 2px var(--space-1);
		border-radius: var(--radius-xs);
		color: var(--text-subtle);
	}
	.crumb:hover {
		color: var(--text);
		background: var(--surface-hover);
	}
	.crumb.done {
		text-decoration: line-through;
	}
	.sub-count {
		font-size: var(--text-xs);
		color: var(--text-subtle);
		font-variant-numeric: tabular-nums;
	}
	.sub-progress {
		height: 3px;
		border-radius: var(--radius-full);
		background: var(--surface-inset);
		overflow: hidden;
	}
	.sub-progress span {
		display: block;
		height: 100%;
		background: var(--accent);
		transition: width var(--transition-fast);
	}
	.sub-list {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
	}
	.sub {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-1) var(--space-3);
		border-radius: var(--radius-md);
		color: var(--text-faint);
	}
	.sub:hover {
		background: var(--surface-hover);
	}
	.sub-check {
		width: 16px;
		height: 16px;
		flex-shrink: 0;
		border-radius: var(--radius-full);
		border: 1.6px solid var(--border-strong);
		display: grid;
		place-items: center;
		color: var(--accent-contrast);
	}
	.sub-check:hover:not(:disabled) {
		border-color: var(--accent);
	}
	.sub-check.on {
		background: var(--accent);
		border-color: var(--accent);
	}
	.sub-check.skipped {
		background: var(--surface-inset);
		border-color: var(--border-strong);
		color: var(--text-subtle);
	}
	.dep-status {
		flex-shrink: 0;
		padding: 1px 6px;
		border-radius: var(--radius-full);
		background: var(--accent-soft);
		color: var(--accent-text);
		font-size: 11px;
		font-weight: var(--weight-medium);
	}
	.dep-status.closed {
		background: var(--surface-hover);
		color: var(--text-faint);
	}
	.sub-title {
		flex: 1;
		min-width: 0;
		text-align: left;
		font-size: var(--text-sm);
		color: var(--text);
		padding: var(--space-1) 0;
		overflow-wrap: anywhere;
	}
	a.sub-title {
		text-decoration: none;
	}
	a.sub-title:hover {
		text-decoration: underline;
	}
	.sub.done .sub-title {
		color: var(--text-subtle);
		text-decoration: line-through;
	}
	.title-wrap {
		position: relative;
		flex-shrink: 0;
	}
	.title-input {
		font-size: var(--text-xl);
		font-weight: var(--weight-semibold);
		line-height: var(--leading-snug);
		color: var(--text);
		border: none;
		background: none;
		resize: none;
		overflow: hidden;
		width: 100%;
		min-height: 2em;
		flex-shrink: 0;
		letter-spacing: var(--tracking-tight);
		overflow-wrap: anywhere;
	}
	.title-input:focus {
		outline: none;
	}
	.char-count {
		position: absolute;
		right: 0;
		bottom: calc(-1 * var(--space-4));
		font-size: var(--text-xs);
		font-weight: var(--weight-medium);
		color: var(--text-faint);
	}
	.char-count.limit {
		color: var(--danger);
	}
	.attrs {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: var(--space-3);
	}
	.attr {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
		min-width: 0;
	}
	.attr-label,
	.section-label {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		font-size: var(--text-xs);
		font-weight: var(--weight-medium);
		color: var(--text-subtle);
	}
	.attr input,
	.desc-input {
		font: inherit;
		color: var(--text);
		background: var(--surface);
		border: 1px solid var(--border-strong);
		border-radius: var(--radius-sm);
		padding: var(--space-2) var(--space-2);
		font-size: var(--text-sm);
		min-width: 0;
		max-width: 100%;
	}
	.attr input:focus,
	.desc-input:focus {
		outline: none;
		border-color: var(--accent);
		box-shadow: 0 0 0 3px var(--accent-ring);
	}
	.section {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}
	.tag-list {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
		align-items: center;
	}
	.tag-chip {
		padding: 3px var(--space-3);
		border-radius: var(--radius-full);
		font-size: var(--text-xs);
		font-weight: var(--weight-medium);
		color: var(--text-muted);
		background: var(--surface-inset);
		border: 1px solid var(--border);
		transition: all var(--transition-fast);
	}
	.tag-chip:hover:not(:disabled) {
		border-color: var(--c);
	}
	.tag-chip.on {
		color: color-mix(in oklab, var(--c), var(--text) 25%);
		background: color-mix(in oklab, var(--c) 18%, var(--surface));
		border-color: color-mix(in oklab, var(--c) 40%, transparent);
	}
	.add-inline input {
		background: none;
		border: 1px dashed var(--border-strong);
		border-radius: var(--radius-full);
		padding: 3px var(--space-3);
		font-size: var(--text-xs);
		color: var(--text);
		width: 100%;
	}
	.add-inline input:focus {
		outline: none;
		border-color: var(--accent);
		border-style: solid;
	}
	/* Links */
	.link-list {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
	}
	.link-item {
		display: flex;
		align-items: center;
		gap: var(--space-2);
	}
	.link-open {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		min-width: 0;
		flex: 1;
		padding: var(--space-1) var(--space-2);
		border-radius: var(--radius-sm);
		font-size: var(--text-sm);
		color: var(--text);
		background: var(--surface-inset);
		border: 1px solid var(--border);
		transition: border-color var(--transition-fast);
	}
	.link-open:hover {
		border-color: var(--accent);
	}
	.link-open.done {
		color: var(--text-faint);
		text-decoration: line-through;
	}
	.link-open.disabled {
		color: var(--text-faint);
		cursor: default;
	}
	.link-open.disabled:hover {
		border-color: var(--border);
	}
	.link-project {
		flex-shrink: 0;
		padding: 1px 6px;
		border-radius: var(--radius-full);
		font-size: 10px;
		font-weight: var(--weight-medium);
		color: var(--text-subtle);
		background: var(--surface-raised);
	}
	.link-del,
	.link-edit-btn {
		display: inline-flex;
		flex-shrink: 0;
		padding: 4px;
		border-radius: var(--radius-full);
		color: var(--text-faint);
	}
	.link-del:hover {
		color: #fff;
		background: var(--danger);
	}
	.link-edit-btn:hover {
		color: var(--text);
		background: var(--surface-active);
	}
	.link-edit {
		display: flex;
		align-items: center;
		gap: var(--space-1);
		min-width: 0;
		flex: 1;
	}
	.link-edit input {
		min-width: 0;
		flex: 1;
		background: var(--surface-inset);
		border: 1px solid var(--border-strong);
		border-radius: var(--radius-sm);
		padding: var(--space-1) var(--space-2);
		font-size: var(--text-sm);
		color: var(--text);
	}
	.link-edit input:focus {
		outline: none;
		border-color: var(--accent);
	}
	.link-save,
	.link-cancel {
		display: inline-flex;
		flex-shrink: 0;
		padding: 4px;
		border-radius: var(--radius-full);
		color: var(--text-faint);
	}
	.link-save:hover {
		color: #fff;
		background: var(--accent);
	}
	.link-cancel:hover {
		color: var(--text);
		background: var(--surface-active);
	}
	.link-add {
		display: flex;
		align-items: center;
		gap: var(--space-2);
	}
	.link-url {
		flex: 1;
	}
	.dep-add {
		align-self: flex-start;
		padding: var(--space-1) var(--space-2);
		margin-left: calc(-1 * var(--space-2));
		border-radius: var(--radius-sm);
		font-size: var(--text-sm);
		color: var(--text-subtle);
	}
	.dep-add:hover {
		background: var(--surface-hover);
		color: var(--text);
	}
	.link-task-picker {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		flex-shrink: 0;
	}
	.link-task-picker :global(.control.ghost) {
		white-space: nowrap;
	}
	.link-picker-filter {
		display: flex;
		align-items: center;
		gap: 4px;
		color: var(--text-faint);
		font-size: var(--text-xs);
		white-space: nowrap;
		cursor: pointer;
	}
	.link-picker-filter input {
		accent-color: var(--accent);
	}

	.desc-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
	}
	.desc-tabs {
		display: inline-flex;
		background: var(--surface-inset);
		border-radius: var(--radius-sm);
		padding: 2px;
		gap: 2px;
	}
	.desc-tabs button {
		padding: 3px var(--space-3);
		font-size: var(--text-xs);
		font-weight: var(--weight-medium);
		color: var(--text-muted);
		border-radius: var(--radius-xs);
	}
	.desc-tabs button.on {
		background: var(--surface-raised);
		color: var(--text);
		box-shadow: var(--shadow-xs);
	}
	.desc-input {
		width: 100%;
		resize: vertical;
		min-height: 160px;
		font-family: var(--font-mono);
		font-size: var(--text-sm);
		line-height: var(--leading-normal);
	}
	.desc-preview {
		min-height: 120px;
		padding: var(--space-3);
		background: var(--surface-inset);
		border: 1px solid var(--border-subtle);
		border-radius: var(--radius-md);
	}
	.empty-preview {
		color: var(--text-faint);
		font-size: var(--text-sm);
	}
	.foot-meta {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-4);
		color: var(--text-faint);
		font-size: var(--text-xs);
	}
	.fm {
		display: inline-flex;
		align-items: center;
		gap: 6px;
	}
	.copy-cta {
		margin-top: auto;
		padding-top: var(--space-2);
	}

	/* Images */
	.img-grid {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(84px, 1fr));
		gap: var(--space-2);
	}
	.thumb {
		position: relative;
		aspect-ratio: 1;
		border-radius: var(--radius-md);
		overflow: hidden;
		border: 1px solid var(--border);
		background: var(--surface-inset);
	}
	.thumb-open {
		display: block;
		width: 100%;
		height: 100%;
		cursor: zoom-in;
	}
	.thumb img {
		width: 100%;
		height: 100%;
		object-fit: cover;
		display: block;
	}
	.thumb-open.file {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 4px;
		padding: var(--space-2);
		color: var(--text-muted);
		text-align: center;
		cursor: pointer;
	}
	.thumb-open.file:hover {
		color: var(--text);
		background: var(--surface-hover);
	}
	.file-name {
		width: 100%;
		font-size: 10px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.thumb-del {
		position: absolute;
		top: 4px;
		right: 4px;
		display: inline-flex;
		padding: 4px;
		border-radius: var(--radius-full);
		background: rgba(0, 0, 0, 0.55);
		color: #fff;
		opacity: 0;
		transition: opacity var(--transition-fast);
	}
	.thumb:hover .thumb-del {
		opacity: 1;
	}
	.thumb-del:hover {
		background: var(--danger);
	}
	.dropzone {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: var(--space-2);
		padding: var(--space-3);
		border: 1px dashed var(--border-strong);
		border-radius: var(--radius-md);
		color: var(--text-subtle);
		font-size: var(--text-xs);
		cursor: pointer;
		transition: all var(--transition-fast);
	}
	.dropzone:hover,
	.dropzone.dragging {
		border-color: var(--accent);
		color: var(--accent-text);
		background: var(--accent-soft);
	}

	@media (max-width: 560px) {
		.attrs {
			grid-template-columns: 1fr;
		}
		.icon-act {
			padding: var(--space-3);
			min-width: 44px;
			min-height: 44px;
			align-items: center;
			justify-content: center;
		}
	}
</style>
