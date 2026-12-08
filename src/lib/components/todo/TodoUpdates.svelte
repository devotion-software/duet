<script lang="ts">
	import { untrack } from 'svelte';
	import Icon from '#lib/components/ui/Icon.svelte';
	import Avatar from '#lib/components/ui/Avatar.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Spinner from '#lib/components/ui/Spinner.svelte';
	import ImageViewer from '#lib/components/ui/ImageViewer.svelte';
	import DocumentViewer from '#lib/components/ui/DocumentViewer.svelte';
	import Markdown from '#lib/components/Markdown.svelte';
	import { toasts } from '#lib/components/ui/toast.svelte';
	import { timeAgo } from '#lib/date';
	import type { Attachment, Todo, TodoUpdate } from '#lib/types';

	interface Props {
		todo: Todo;
		canEdit: boolean;
		/** Owners can delete anyone's update; everyone else only their own. */
		canManage: boolean;
		currentUserId: string;
		/** The task as the server sees it after a change (its update count moves). */
		onTodoChanged?: (raw: Record<string, unknown>) => void;
		/** Sent with requests so this tab ignores its own realtime echo. */
		clientId?: string;
	}
	let { todo, canEdit, canManage, currentUserId, onTodoChanged, clientId }: Props = $props();

	let updates = $state<TodoUpdate[] | null>(null);
	let loadedFor = $state<string | null>(null);
	let failed = $state(false);

	const hydrate = (u: Record<string, unknown>): TodoUpdate => ({
		...(u as unknown as TodoUpdate),
		createdAt: new Date(u.createdAt as string),
		updatedAt: new Date(u.updatedAt as string)
	});
	const base = $derived(`/api/projects/${todo.projectId}`);
	const headers = $derived<Record<string, string>>(clientId ? { 'x-client-id': clientId } : {});

	async function load(id: string) {
		try {
			const res = await fetch(`${base}/todos/${id}/updates`);
			if (!res.ok) throw new Error();
			const body = (await res.json()) as { updates: Record<string, unknown>[] };
			if (id !== todo.id) return;
			updates = body.updates.map(hydrate);
			loadedFor = id;
			failed = false;
		} catch {
			if (id === todo.id) failed = true;
		}
	}

	// Reload when the task is replaced by a fresh server copy: posting, editing or
	// deleting an update (here or in another session) bumps its updatedAt.
	$effect(() => {
		void todo.updatedAt;
		void todo.updateCount;
		const id = todo.id;
		const fresh = untrack(() => loadedFor !== id);
		if (fresh) updates = null;
		const timer = setTimeout(() => load(id), fresh ? 0 : 300);
		return () => clearTimeout(timer);
	});

	async function request(url: string, init: RequestInit) {
		const res = await fetch(url, { ...init, headers: { ...headers, ...(init.headers ?? {}) } });
		if (!res.ok) {
			const err = await res.json().catch(() => null);
			throw new Error(err?.message ?? 'Something went wrong');
		}
		return res.json();
	}

	// ── Composer ──
	let draft = $state('');
	let pending = $state<File[]>([]);
	let posting = $state(false);
	let dragging = $state(false);
	let fileInput = $state<HTMLInputElement>();
	const canPost = $derived(!posting && (!!draft.trim() || pending.length > 0));

	function addFiles(files: Iterable<File>) {
		pending = [...pending, ...files].slice(0, 10);
	}
	function onComposerPaste(e: ClipboardEvent) {
		const files = [...(e.clipboardData?.items ?? [])]
			.filter((i) => i.kind === 'file')
			.map((i) => i.getAsFile())
			.filter((f): f is File => !!f);
		if (!files.length) return;
		// Keep the panel's own paste handler from also attaching these to the task.
		e.preventDefault();
		e.stopPropagation();
		addFiles(files);
	}
	// Files dropped anywhere in the Updates section go to the composer, not the task's
	// attachments, so the section stops these events before the panel's page-wide handler.
	let dragDepth = 0;
	const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files');
	function onDragEnter(e: DragEvent) {
		if (!canEdit || !hasFiles(e)) return;
		dragDepth++;
		dragging = true;
	}
	function onDragLeave(e: DragEvent) {
		if (!canEdit || !hasFiles(e)) return;
		dragDepth = Math.max(0, dragDepth - 1);
		if (!dragDepth) dragging = false;
	}
	function onDragOver(e: DragEvent) {
		if (!canEdit || !hasFiles(e)) return;
		e.preventDefault();
		e.stopPropagation();
	}
	function onDrop(e: DragEvent) {
		if (!canEdit || !hasFiles(e)) return;
		e.preventDefault();
		e.stopPropagation();
		dragDepth = 0;
		dragging = false;
		if (e.dataTransfer?.files.length) addFiles(e.dataTransfer.files);
	}

	async function post() {
		if (!canPost) return;
		posting = true;
		try {
			const form = new FormData();
			form.append('body', draft);
			for (const f of pending) form.append('file', f);
			const { update, todo: fresh } = await request(`${base}/todos/${todo.id}/updates`, {
				method: 'POST',
				body: form
			});
			updates = [...(updates ?? []), hydrate(update)];
			draft = '';
			pending = [];
			if (fresh) onTodoChanged?.(fresh);
		} catch (e) {
			toasts.error((e as Error).message);
		} finally {
			posting = false;
		}
	}
	function onComposerKeydown(e: KeyboardEvent) {
		// ⌘/Ctrl-Enter posts; stop it reaching the panel, where it means "save and close".
		if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
			e.preventDefault();
			e.stopPropagation();
			post();
		}
	}

	// ── Editing & deleting ──
	let editingId = $state<string | null>(null);
	let editDraft = $state('');
	function startEdit(u: TodoUpdate) {
		editingId = u.id;
		editDraft = u.body ?? '';
	}
	async function saveEdit(u: TodoUpdate) {
		try {
			const { update, todo: fresh } = await request(`${base}/updates/${u.id}`, {
				method: 'PATCH',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ body: editDraft })
			});
			updates = (updates ?? []).map((x) => (x.id === u.id ? hydrate(update) : x));
			editingId = null;
			if (fresh) onTodoChanged?.(fresh);
		} catch (e) {
			toasts.error((e as Error).message);
		}
	}
	async function remove(u: TodoUpdate) {
		if (!confirm('Delete this update and any files on it?')) return;
		const prev = updates;
		updates = (updates ?? []).filter((x) => x.id !== u.id);
		try {
			const { todo: fresh } = await request(`${base}/updates/${u.id}`, { method: 'DELETE' });
			if (fresh) onTodoChanged?.(fresh);
		} catch (e) {
			updates = prev;
			toasts.error((e as Error).message);
		}
	}

	// ── Viewing files ──
	const images = $derived(
		(updates ?? []).flatMap((u) => u.attachments.filter((a) => a.mime?.startsWith('image/')))
	);
	const viewerImages = $derived(images.map((a) => ({ src: a.url, name: a.name })));
	let viewing = $state<number | null>(null);
	let viewingDoc = $state<Attachment | null>(null);
	function open(a: Attachment) {
		if (a.mime?.startsWith('image/')) viewing = images.findIndex((i) => i.id === a.id);
		else viewingDoc = a;
	}
	const wasEdited = (u: TodoUpdate) => u.updatedAt.getTime() - u.createdAt.getTime() > 1000;
	const authorLabel = (u: TodoUpdate) => {
		const who = u.author ? u.author.name || u.author.email : 'Someone';
		return u.source === 'ai' ? `AI on behalf of ${who}` : who;
	};
</script>

<div
	class="section"
	id="jump-updates"
	role="group"
	aria-label="Updates"
	ondragenter={onDragEnter}
	ondragleave={onDragLeave}
	ondragover={onDragOver}
	ondrop={onDrop}
>
	<div class="head">
		<span class="section-label"><Icon name="message-square" size={14} /> Updates</span>
		{#if updates?.length}<span class="count">{updates.length}</span>{/if}
	</div>

	{#if failed && !updates}
		<p class="empty">Couldn't load updates.</p>
	{:else if !updates}
		<div class="empty"><Spinner size={14} /></div>
	{:else if updates.length}
		<ol class="feed">
			{#each updates as u (u.id)}
				{@const mine = u.author?.id === currentUserId}
				<li class="entry">
					<Avatar
						name={u.author?.name}
						email={u.author?.email}
						image={u.author?.image}
						isAi={u.source === 'ai'}
						size={24}
					/>
					<div class="body">
						<div class="who">
							<strong>{authorLabel(u)}</strong>
							<time datetime={u.createdAt.toISOString()} title={u.createdAt.toLocaleString()}>
								{timeAgo(u.createdAt)}{wasEdited(u) ? ' · edited' : ''}
							</time>
							{#if canEdit && editingId !== u.id}
								<span class="actions">
									{#if mine}
										<button class="act" title="Edit update" onclick={() => startEdit(u)}>
											<Icon name="pencil" size={12} />
										</button>
									{/if}
									{#if mine || canManage}
										<button class="act danger" title="Delete update" onclick={() => remove(u)}>
											<Icon name="trash" size={12} />
										</button>
									{/if}
								</span>
							{/if}
						</div>
						{#if editingId === u.id}
							<textarea
								class="input"
								rows="3"
								bind:value={editDraft}
								onkeydown={(e) => {
									if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
										e.preventDefault();
										e.stopPropagation();
										saveEdit(u);
									} else if (e.key === 'Escape') {
										e.stopPropagation();
										editingId = null;
									}
								}}
							></textarea>
							<div class="row-end">
								<Button size="sm" variant="ghost" onclick={() => (editingId = null)}>Cancel</Button>
								<Button size="sm" variant="primary" onclick={() => saveEdit(u)}>Save</Button>
							</div>
						{:else if u.body}
							<div class="text"><Markdown source={u.body} /></div>
						{/if}
						{#if u.attachments.length}
							<div class="files">
								{#each u.attachments as a (a.id)}
									<button class="file" onclick={() => open(a)} title={a.name}>
										{#if a.mime?.startsWith('image/')}
											<img src={a.url} alt={a.name ?? 'image'} loading="lazy" />
										{:else}
											<Icon name={a.mime?.startsWith('video/') ? 'play' : 'file'} size={18} />
											<span class="file-name">{a.name}</span>
										{/if}
									</button>
								{/each}
							</div>
						{/if}
					</div>
				</li>
			{/each}
		</ol>
	{:else if !canEdit}
		<p class="empty">No updates yet.</p>
	{/if}

	{#if canEdit}
		<div
			class="composer"
			class:dragging
			role="group"
			aria-label="Post an update"
		>
			<textarea
				class="input"
				rows="2"
				placeholder="Post an update… markdown supported, paste or drop images"
				bind:value={draft}
				onpaste={onComposerPaste}
				onkeydown={onComposerKeydown}
				maxlength="15000"
			></textarea>
			{#if pending.length}
				<ul class="pending">
					{#each pending as f, i (i)}
						<li>
							<Icon name={f.type.startsWith('image/') ? 'image' : 'file'} size={12} />
							<span class="truncate">{f.name || 'pasted image'}</span>
							<button
								aria-label="Remove file"
								onclick={() => (pending = pending.filter((_, j) => j !== i))}
							>
								<Icon name="x" size={11} />
							</button>
						</li>
					{/each}
				</ul>
			{/if}
			<div class="row-end">
				<input
					bind:this={fileInput}
					type="file"
					multiple
					hidden
					onchange={(e) => {
						const input = e.currentTarget as HTMLInputElement;
						if (input.files) addFiles(input.files);
						input.value = '';
					}}
				/>
				<button class="attach" title="Attach files" onclick={() => fileInput?.click()}>
					<Icon name="upload" size={14} /> Attach
				</button>
				<span class="spacer"></span>
				<Button size="sm" variant="primary" loading={posting} disabled={!canPost} onclick={post}>Post</Button>
			</div>
		</div>
	{/if}
</div>

<ImageViewer images={viewerImages} bind:index={viewing} />
<DocumentViewer
	doc={viewingDoc && { src: viewingDoc.url, name: viewingDoc.name, mime: viewingDoc.mime }}
	onClose={() => (viewingDoc = null)}
/>

<style>
	.section {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}
	.head {
		display: flex;
		align-items: center;
		justify-content: space-between;
	}
	.section-label {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		font-size: var(--text-xs);
		font-weight: var(--weight-medium);
		color: var(--text-subtle);
	}
	.count {
		font-size: var(--text-xs);
		color: var(--text-faint);
	}
	.empty {
		display: flex;
		font-size: var(--text-sm);
		color: var(--text-faint);
		margin: 0;
	}
	.feed {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
	}
	.entry {
		display: flex;
		gap: var(--space-2);
		align-items: flex-start;
	}
	.body {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
	}
	.who {
		display: flex;
		align-items: baseline;
		gap: var(--space-2);
		font-size: var(--text-sm);
		min-height: 24px;
	}
	.who strong {
		font-weight: var(--weight-medium);
		color: var(--text);
	}
	.who time {
		font-size: var(--text-xs);
		color: var(--text-faint);
	}
	.actions {
		margin-left: auto;
		display: inline-flex;
		gap: 2px;
		opacity: 0;
		transition: opacity var(--transition-fast);
	}
	.entry:hover .actions,
	.actions:focus-within {
		opacity: 1;
	}
	@media (hover: none) {
		.actions {
			opacity: 1;
		}
	}
	.act {
		display: inline-flex;
		padding: 4px;
		border-radius: var(--radius-full);
		color: var(--text-faint);
	}
	.act:hover {
		color: var(--text);
		background: var(--surface-hover);
	}
	.act.danger:hover {
		color: #fff;
		background: var(--danger);
	}
	.text {
		font-size: var(--text-sm);
		color: var(--text);
		overflow-wrap: anywhere;
	}
	.files {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(72px, 1fr));
		gap: var(--space-2);
		margin-top: var(--space-1);
	}
	.file {
		aspect-ratio: 1;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 4px;
		padding: 0;
		border-radius: var(--radius-md);
		overflow: hidden;
		border: 1px solid var(--border);
		background: var(--surface-inset);
		color: var(--text-muted);
		cursor: zoom-in;
	}
	.file:hover {
		color: var(--text);
		border-color: var(--border-strong);
	}
	.file img {
		width: 100%;
		height: 100%;
		object-fit: cover;
		display: block;
	}
	.file-name {
		width: 100%;
		padding: 0 var(--space-1);
		font-size: 10px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.composer {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		border-radius: var(--radius-md);
	}
	.composer.dragging {
		outline: 2px dashed var(--accent);
		outline-offset: 2px;
	}
	.input {
		width: 100%;
		resize: vertical;
		font: inherit;
		font-size: var(--text-sm);
		color: var(--text);
		background: var(--surface);
		border: 1px solid var(--border-strong);
		border-radius: var(--radius-sm);
		padding: var(--space-2);
	}
	.input:focus {
		outline: none;
		border-color: var(--accent);
		box-shadow: 0 0 0 3px var(--accent-ring);
	}
	.pending {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-1);
	}
	.pending li {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		max-width: 200px;
		padding: 2px 4px 2px 8px;
		border-radius: var(--radius-full);
		background: var(--surface-inset);
		font-size: var(--text-xs);
		color: var(--text-muted);
	}
	.pending button {
		display: inline-flex;
		padding: 2px;
		border-radius: var(--radius-full);
		color: var(--text-faint);
	}
	.pending button:hover {
		color: var(--text);
		background: var(--surface-hover);
	}
	.row-end {
		display: flex;
		align-items: center;
		justify-content: flex-end;
		gap: var(--space-2);
	}
	.attach {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		padding: 4px var(--space-2);
		border-radius: var(--radius-sm);
		font-size: var(--text-sm);
		color: var(--text-subtle);
	}
	.attach:hover {
		color: var(--text);
		background: var(--surface-hover);
	}
	.spacer {
		flex: 1;
	}
</style>
