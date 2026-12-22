<script lang="ts">
	import { untrack } from 'svelte';
	import Modal from './ui/Modal.svelte';
	import Button from './ui/Button.svelte';
	import Icon from './ui/Icon.svelte';
	import Select, { type SelectOption } from './ui/Select.svelte';
	import Spinner from './ui/Spinner.svelte';
	import { toasts } from './ui/toast.svelte';
	import { sentryFetch } from '#lib/sentryClient';
	import type { SentryProjectLink } from '#lib/sentryIssues';

	interface Props {
		open: boolean;
		projectId: string;
		onChanged: () => void;
	}
	let { open = $bindable(), projectId, onChanged }: Props = $props();

	interface Connection {
		connectionId: string;
		orgSlug: string;
		projects: { id: string; slug: string; name: string }[];
		error?: string;
	}
	let links = $state<SentryProjectLink[]>([]);
	let connections = $state<Connection[] | null>(null);
	let failed = $state('');
	let choice = $state<string | null>(null);
	let busy = $state(false);

	const base = $derived(`/api/projects/${projectId}/sentry/links`);

	$effect(() => {
		const url = base;
		if (!open) return;
		untrack(() => {
			connections = null;
			links = [];
			failed = '';
			choice = null;
		});
		let stale = false;
		sentryFetch<{ links: SentryProjectLink[]; connections: Connection[] }>(url)
			.then((r) => {
				if (stale) return;
				links = r.links;
				connections = r.connections;
			})
			.catch((e: Error) => {
				if (!stale) failed = e.message;
			});
		return () => (stale = true);
	});

	// Working links are left out; one that lost its connection can be linked again.
	const options = $derived.by((): SelectOption[] => {
		const working = new Set(links.filter((l) => l.available).map((l) => `${l.orgSlug}/${l.projectSlug}`));
		return (connections ?? []).flatMap((c) =>
			c.projects
				.filter((p) => !working.has(`${c.orgSlug}/${p.slug}`))
				.map((p) => ({ value: `${c.connectionId}:${p.id}`, label: p.slug, group: c.orgSlug }))
		);
	});

	async function change(url: string, init: RequestInit) {
		if (busy) return;
		busy = true;
		try {
			links = (await sentryFetch<{ links: SentryProjectLink[] }>(url, init)).links;
			choice = null;
			onChanged();
		} catch (e) {
			toasts.error((e as Error).message);
		} finally {
			busy = false;
		}
	}

	function add() {
		if (!choice) return;
		const [connectionId, sentryProjectId] = choice.split(':');
		change(base, { method: 'POST', body: JSON.stringify({ connectionId, sentryProjectId }) });
	}

	function remove(link: SentryProjectLink) {
		if (!confirm(`Unlink ${link.projectSlug}? Tasks already created from its issues are kept.`)) return;
		change(`${base}/${link.id}`, { method: 'DELETE' });
	}
</script>

<Modal
	bind:open
	title="Linked Sentry projects"
	subtitle="Everyone in this Duet project can see the issues from these."
	size="md"
>
	{#if failed}
		<p class="problem">{failed}</p>
	{:else if !connections}
		<div class="loading"><Spinner /></div>
	{:else}
		{#if links.length}
			<ul>
				{#each links as link (link.id)}
					<li>
						<div class="info">
							<span class="name">{link.projectSlug}</span>
							<span class="meta">
								{link.orgSlug}
								{#if !link.available}
									· <span class="broken">Unavailable. Link it again to fix this</span>
								{/if}
							</span>
						</div>
						<button class="remove" title="Unlink" aria-label="Unlink {link.projectSlug}" disabled={busy} onclick={() => remove(link)}>
							<Icon name="trash" size={16} />
						</button>
					</li>
				{/each}
			</ul>
		{/if}
		{#each connections as c (c.connectionId)}
			{#if c.error}<p class="problem">{c.orgSlug}: {c.error}</p>{/if}
		{/each}
		{#if connections.length}
			<div class="add">
				<div class="pick">
					<Select {options} bind:value={choice} placeholder="Choose a Sentry project" aria-label="Sentry project" />
				</div>
				<Button variant="primary" loading={busy} disabled={!choice} onclick={add}>Link</Button>
			</div>
		{:else}
			<p class="none">
				To link a project, first <a href="/app/settings#sentry">connect a Sentry organisation</a> in your
				settings.
			</p>
		{/if}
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
		gap: var(--space-1);
		margin-bottom: var(--space-4);
	}
	li {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		padding: var(--space-2) var(--space-3);
		border: 1px solid var(--border);
		border-radius: var(--radius-md);
	}
	.info {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
	}
	.name {
		font-size: var(--text-sm);
		font-weight: var(--weight-medium);
	}
	.meta {
		font-size: var(--text-xs);
		color: var(--text-subtle);
	}
	.broken {
		color: var(--danger);
	}
	.remove {
		display: inline-flex;
		padding: 6px;
		border-radius: var(--radius-sm);
		color: var(--text-subtle);
	}
	.remove:hover {
		background: var(--danger-soft);
		color: var(--danger);
	}
	.add {
		display: flex;
		align-items: center;
		gap: var(--space-2);
	}
	.pick {
		flex: 1;
		min-width: 0;
	}
	.problem {
		margin-bottom: var(--space-3);
		padding: var(--space-2) var(--space-3);
		border-radius: var(--radius-md);
		background: var(--warning-soft);
		font-size: var(--text-sm);
	}
	.none {
		font-size: var(--text-sm);
		color: var(--text-muted);
	}
	.none a {
		color: var(--accent-text);
		text-decoration: underline;
	}
</style>
