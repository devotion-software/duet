<script lang="ts">
	import Icon from './ui/Icon.svelte';

	interface Props {
		projectId: string;
		/** The project's version URL; nothing is shown (or fetched) when it's empty. */
		versionUrl: string | null | undefined;
		/**
		 * `pill` (project header) or `text`: plain small text that keeps its line while loading
		 * and hides errors, for compact places like the home page cards.
		 */
		variant?: 'pill' | 'text';
	}
	let { projectId, versionUrl, variant = 'pill' }: Props = $props();

	let result = $state<{ version?: string; error?: string } | null>(null);

	// Fetched through Duet's server (avoids CORS); re-runs when the project or URL changes,
	// and again whenever the tab regains focus, keeping the shown result until the new one lands.
	$effect(() => {
		result = null;
		if (!versionUrl) return;
		const url = `/api/projects/${projectId}/version`;
		let stale = false;
		const load = () =>
			fetch(url)
				.then((res) => (res.ok ? res.json() : { error: 'Couldn’t load the version' }))
				.catch(() => ({ error: 'Couldn’t load the version' }))
				.then((r) => {
					if (!stale) result = r;
				});
		load();

		// Switching tabs fires both visibilitychange and focus; only fetch once for them.
		let last = Date.now();
		const refetch = () => {
			if (document.visibilityState !== 'visible' || Date.now() - last < 1000) return;
			last = Date.now();
			load();
		};
		document.addEventListener('visibilitychange', refetch);
		window.addEventListener('focus', refetch);
		return () => {
			stale = true;
			document.removeEventListener('visibilitychange', refetch);
			window.removeEventListener('focus', refetch);
		};
	});

	/** "1.4.0" → "v1.4.0"; values that don't start with a digit are shown as they are. */
	const label = $derived(
		result?.version ? (/^\d/.test(result.version) ? `v${result.version}` : result.version) : ''
	);
</script>

{#if variant === 'text'}
	{#if result?.version}
		<span class="text" title="Version from {versionUrl}">{label}</span>
	{:else if versionUrl && !result}
		<span class="text" aria-hidden="true">&nbsp;</span>
	{/if}
{:else if result?.version}
	<span class="version" title="Version from {versionUrl}">{label}</span>
{:else if result?.error}
	<span class="version error" title="{result.error} ({versionUrl})"
		><Icon name="alert-circle" size={12} strokeWidth={2.25} />Version unavailable</span
	>
{/if}

<style>
	.version {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		padding: 1px var(--space-2);
		border-radius: var(--radius-full);
		font-family: var(--font-mono);
		font-size: var(--text-xs);
		white-space: nowrap;
		color: var(--text-muted);
		background: var(--surface-inset);
		border: 1px solid var(--border-subtle);
	}
	.text {
		display: block;
		font-family: var(--font-mono);
		font-size: var(--text-xs);
		line-height: var(--leading-normal);
		color: var(--text-subtle);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.error {
		font-family: inherit;
		color: var(--text-faint);
		border-style: dashed;
	}
</style>
