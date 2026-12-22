<script lang="ts">
	import Icon from './ui/Icon.svelte';
	import { timeAgo } from '#lib/date';
	import type { SentryIssue } from '#lib/sentryIssues';

	let { issue }: { issue: SentryIssue } = $props();

	const plural = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
	const serious = $derived(issue.level === 'error' || issue.level === 'fatal');
</script>

<div class="issue">
	<span class="title">{issue.title}</span>
	{#if issue.culprit}<span class="culprit">{issue.culprit}</span>{/if}
	<span class="meta">
		<span class="level" class:serious>{issue.level}</span>
		{#if issue.url}
			<a href={issue.url} target="_blank" rel="noopener noreferrer" title="Open in Sentry">
				{issue.shortId}<Icon name="external-link" size={11} />
			</a>
		{:else}
			{issue.shortId}
		{/if}
		· {plural(issue.events, 'event')} · {plural(issue.users, 'user')}
		{#if issue.lastSeen}· {timeAgo(new Date(issue.lastSeen))}{/if}
	</span>
</div>

<style>
	.issue {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 2px;
	}
	.title {
		font-size: var(--text-sm);
		font-weight: var(--weight-medium);
		overflow-wrap: anywhere;
	}
	.culprit {
		font-family: var(--font-mono);
		font-size: var(--text-xs);
		color: var(--text-muted);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.meta {
		font-size: var(--text-xs);
		color: var(--text-subtle);
	}
	.meta a {
		display: inline-flex;
		align-items: center;
		gap: 3px;
		color: var(--accent-text);
	}
	.meta a:hover {
		text-decoration: underline;
	}
	.level {
		padding: 0 var(--space-1);
		margin-right: 2px;
		border-radius: var(--radius-xs);
		background: var(--surface-inset);
	}
	.level.serious {
		background: var(--danger-soft);
		color: var(--danger);
	}
</style>
