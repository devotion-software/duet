<script lang="ts">
	import { goto } from '$app/navigation';
	import Button from '#lib/components/ui/Button.svelte';
	import SentryIssueInfo from '#lib/components/SentryIssueInfo.svelte';
	import { toasts } from '#lib/components/ui/toast.svelte';
	import { createSentryTask } from '#lib/sentryClient';

	let { data } = $props();
	const found = $derived('error' in data.resolved ? null : data.resolved);
	let creating = $state(false);

	async function create() {
		if (!found || creating) return;
		creating = true;
		try {
			const { task } = await createSentryTask(found.project.id, found.linkId, found.issue.id);
			await goto(`/app/${task.slug ?? found.project.slug}${task.slug ? `?task=${task.id}` : ''}`);
		} catch (e) {
			toasts.error((e as Error).message);
		} finally {
			creating = false;
		}
	}
</script>

<svelte:head><title>Sentry issue · Duet</title></svelte:head>

<div class="wrap">
	<section class="card">
		{#if found}
			<h1>Create a task in {found.project.name}</h1>
			<SentryIssueInfo issue={found.issue} />
			{#if found.task}
				<p>This issue already has a task, in a project you’re not in.</p>
			{:else if !found.canEdit}
				<p>You have view-only access to this project, so you can’t create tasks in it.</p>
			{/if}
			<div class="actions">
				<Button variant="ghost" href="/app/{found.project.slug}">Go to project</Button>
				{#if found.canEdit && !found.task}
					<Button variant="primary" icon="plus" loading={creating} onclick={create}>Create task</Button>
				{/if}
			</div>
		{:else if 'error' in data.resolved}
			<h1>Can’t use this Sentry issue</h1>
			<p>{data.resolved.error}.</p>
			<div class="actions"><Button href="/app">Go to your projects</Button></div>
		{/if}
	</section>
</div>

<style>
	.wrap {
		width: 100%;
		max-width: 600px;
		margin: 0 auto;
		padding: var(--space-12) var(--space-4);
	}
	.card {
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
		padding: var(--space-5);
		background: var(--surface);
		border: 1px solid var(--border);
		border-radius: var(--radius-lg);
		box-shadow: var(--shadow-sm);
	}
	h1 {
		font-size: var(--text-lg);
	}
	p {
		font-size: var(--text-sm);
		color: var(--text-muted);
	}
	.actions {
		display: flex;
		justify-content: flex-end;
		gap: var(--space-2);
	}
</style>
