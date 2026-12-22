<script lang="ts">
	import Button from './ui/Button.svelte';

	interface Props {
		projectId: string;
		/** Change this to count again, e.g. after linking a Sentry project. */
		revision?: number;
		/** Whether the project has any Sentry links; the button only shows when it does. */
		linked?: boolean;
		onclick: () => void;
	}
	let { projectId, revision = 0, linked = $bindable(false), onclick }: Props = $props();

	interface Summary {
		linked: boolean;
		count: number;
		more: boolean;
		problems: string[];
		unavailable: boolean;
	}
	let summary = $state<Summary | null>(null);

	// The server caches Sentry's answer for a minute, so check at that pace while the tab is visible.
	const REFRESH_MS = 60_000;
	$effect(() => {
		void revision;
		const url = `/api/projects/${projectId}/sentry`;
		let stale = false;
		let last = 0;
		const load = async () => {
			last = Date.now();
			const next = await fetch(url)
				.then((res) => (res.ok ? (res.json() as Promise<Summary>) : null))
				.catch(() => null);
			// A failed check keeps the last count rather than hiding the button.
			if (stale || !next) return;
			summary = next;
			linked = next.linked;
		};
		const tick = () => {
			if (document.visibilityState === 'visible' && Date.now() - last >= REFRESH_MS) load();
		};
		load();
		const timer = setInterval(tick, 5000);
		document.addEventListener('visibilitychange', tick);
		return () => {
			stale = true;
			summary = null;
			linked = false;
			clearInterval(timer);
			document.removeEventListener('visibilitychange', tick);
		};
	});

	const count = $derived(summary && (summary.more || summary.count > 100 ? '100+' : String(summary.count)));
	const title = $derived(
		!summary
			? ''
			: summary.problems.length
				? `${summary.unavailable ? 'Sentry unavailable' : 'Some issues couldn’t be loaded'}\n${summary.problems.join('\n')}`
				: `${count} unresolved Sentry issue${count === '1' ? '' : 's'}`
	);
</script>

{#if summary?.linked}
	<Button
		class="btn-sentry"
		variant="ghost"
		size="sm"
		icon="alert-circle"
		{title}
		aria-label={summary.unavailable ? 'Sentry unavailable' : `Sentry issues: ${count}`}
		{onclick}
	>
		{#if summary.unavailable}
			Sentry unavailable
		{:else}
			Sentry {count}{summary.problems.length ? ' (incomplete)' : ''}
		{/if}
	</Button>
{/if}
