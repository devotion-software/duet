<script lang="ts">
	import markLight from '#lib/assets/duet-light.svg';
	import markDark from '#lib/assets/duet-dark.svg';

	interface Props {
		size?: number;
		withText?: boolean;
	}
	let { size = 28, withText = true }: Props = $props();
</script>

<span class="logo" style="--logo-size: {size}px">
	<!-- The Duet icon; the light or dark version follows the app theme (see <style>). -->
	<img class="mark light" src={markLight} width={size} height={size} alt="" />
	<img class="mark dark" src={markDark} width={size} height={size} alt="" />
	{#if withText}
		<span class="word">Duet</span>
	{/if}
</span>

<style>
	.logo {
		display: inline-flex;
		align-items: center;
		gap: 0.55em;
	}

	.mark {
		flex-shrink: 0;
	}
	.dark {
		display: none;
	}

	/* Dark variant: explicit dark theme, or "system" theme on a dark OS (mirrors tokens.css). */
	:global(:root[data-theme='dark']) .light {
		display: none;
	}
	:global(:root[data-theme='dark']) .dark {
		display: block;
	}
	@media (prefers-color-scheme: dark) {
		:global(:root[data-theme='system']) .light {
			display: none;
		}
		:global(:root[data-theme='system']) .dark {
			display: block;
		}
	}

	.word {
		font-size: calc(var(--logo-size) * 0.72);
		font-weight: var(--weight-bold);
		letter-spacing: var(--tracking-tight);
		color: var(--text);
	}
</style>
