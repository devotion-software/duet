<script lang="ts">
	import { untrack } from 'svelte';
	import { SvelteSet } from 'svelte/reactivity';
	import Modal from './ui/Modal.svelte';
	import Button from './ui/Button.svelte';
	import Spinner from './ui/Spinner.svelte';
	import SentryIssueInfo from './SentryIssueInfo.svelte';
	import { toasts } from './ui/toast.svelte';
	import { createSentryTask, sentryFetch } from '#lib/sentryClient';
	import type { SentryIssue, SentryIssueTask } from '#lib/sentryIssues';

	interface Props {
		open: boolean;
		projectId: string;
		/** Identifies this tab, so it ignores the live update for a task it just created. */
		clientId: string;
		canEdit: boolean;
		onCreated: (todo: Record<string, unknown>) => void;
		onOpenTask: (task: SentryIssueTask) => void;
		/** Opens the linked-projects dialog; owners only. */
		onManage?: () => void;
	}
	let { open = $bindable(), projectId, clientId, canEdit, onCreated, onOpenTask, onManage }: Props = $props();

	interface Issues {
		issues: SentryIssue[];
		linkIds: Record<string, string>;
		tasks: Record<string, SentryIssueTask>;
		more: boolean;
		problems: string[];
	}
	let data = $state<Issues | null>(null);
	let failed = $state('');
	const creating = new SvelteSet<string>();

	$effect(() => {
		const id = projectId;
		if (!open) return;
		untrack(() => {
			data = null;
			failed = '';
		});
		let stale = false;
		sentryFetch<Issues>(`/api/projects/${id}/sentry/issues`)
			.then((r) => {
				if (!stale) data = r;
			})
			.catch((e: Error) => {
				if (!stale) failed = e.message;
			});
		return () => (stale = true);
	});

	const severalProjects = $derived(new Set(data?.issues.map((i) => i.project.id)).size > 1);

	async function create(issue: SentryIssue) {
		if (!data || creating.has(issue.id)) return;
		creating.add(issue.id);
		try {
			const result = await createSentryTask(projectId, data.linkIds[issue.project.id], issue.id, clientId);
			if (result.todo) onCreated(result.todo);
			data.tasks[issue.id] = result.task;
		} catch (e) {
			toasts.error((e as Error).message);
		} finally {
			creating.delete(issue.id);
		}
	}

	function openTask(task: SentryIssueTask) {
		open = false;
		onOpenTask(task);
	}

	function manage() {
		open = false;
		onManage?.();
	}
</script>

<Modal bind:open title="Sentry issues" subtitle="Unresolved issues seen in the last 90 days." size="lg">
	{#if failed}
		<p class="note problem">{failed}</p>
	{:else if !data}
		<div class="loading"><Spinner /></div>
	{:else}
		{#each data.problems as problem (problem)}
			<p class="note problem">{problem}</p>
		{/each}
		{#if data.issues.length}
			<ul>
				{#each data.issues as issue (issue.id)}
					{@const task = data.tasks[issue.id]}
					<li>
						<div class="main">
							<SentryIssueInfo {issue} />
							{#if severalProjects}<span class="project">{issue.project.slug}</span>{/if}
						</div>
						{#if task?.slug}
							<Button variant="ghost" size="sm" icon="arrow-right" title={task.title} onclick={() => openTask(task)}>
								Open task
							</Button>
						{:else if task}
							<span class="elsewhere">Has a task in a project you’re not in</span>
						{:else if canEdit}
							<Button
								variant="secondary"
								size="sm"
								icon="plus"
								loading={creating.has(issue.id)}
								onclick={() => create(issue)}
							>
								Create task
							</Button>
						{/if}
					</li>
				{/each}
			</ul>
			{#if data.more}
				<p class="note">Only the most recently seen issues are listed. The rest are in Sentry.</p>
			{/if}
		{:else if !data.problems.length}
			<p class="note empty">No unresolved issues.</p>
		{/if}
	{/if}
	{#if onManage}
		<div class="manage">
			<Button variant="ghost" size="sm" icon="link" onclick={manage}>Linked Sentry projects</Button>
		</div>
	{/if}
</Modal>

<style>
	.loading {
		display: grid;
		place-items: center;
		padding: var(--space-6);
	}
	ul {
		display: flex;
		flex-direction: column;
	}
	li {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		padding: var(--space-3) 0;
		border-bottom: 1px solid var(--border-subtle);
	}
	li:first-child {
		padding-top: 0;
	}
	li > :global(.btn) {
		flex-shrink: 0;
	}
	.main {
		flex: 1;
		min-width: 0;
	}
	.project,
	.elsewhere {
		font-size: var(--text-xs);
		color: var(--text-subtle);
	}
	.elsewhere {
		max-width: 14ch;
		text-align: right;
	}
	.note {
		font-size: var(--text-sm);
		color: var(--text-muted);
		margin-top: var(--space-3);
	}
	.note.problem {
		margin: 0 0 var(--space-3);
		padding: var(--space-2) var(--space-3);
		border-radius: var(--radius-md);
		background: var(--warning-soft);
		color: var(--text);
	}
	.note.empty {
		text-align: center;
		padding: var(--space-5);
		margin: 0;
	}
	.manage {
		margin-top: var(--space-4);
	}
	@media (max-width: 520px) {
		li {
			flex-direction: column;
			align-items: stretch;
		}
	}
</style>
