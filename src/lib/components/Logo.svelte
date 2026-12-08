<script lang="ts">
	interface Props {
		size?: number;
		withText?: boolean;
	}
	let { size = 28, withText = true }: Props = $props();
</script>

<span class="logo" style="--logo-size: {size}px">
	<!-- Ring + heart + double check = "duet". Colours follow the app theme (see <style>). -->
	<svg class="mark" width={size} height={size} viewBox="0 0 120 120" aria-hidden="true">
		<rect class="bg" width="120" height="120" rx="28" />
		<circle class="ring" cx="60" cy="66" r="28" fill="none" stroke-width="8" />
		<path
			class="heart"
			transform="translate(45.3 20.4) scale(1.222)"
			d="M12 21C4 15.5 1 11 3 7C4.6 3.8 9 3.4 12 7C15 3.4 19.4 3.8 21 7C23 11 20 15.5 12 21Z"
			stroke-width="3.3"
			paint-order="stroke"
		/>
		<g
			class="check"
			fill="none"
			stroke-width="5"
			stroke-linecap="round"
			stroke-linejoin="round"
		>
			<path d="M44 67L51 74L63 62" />
			<path d="M57 68L63 74L76 61" />
		</g>
	</svg>
	{#if withText}
		<span class="word">Duet</span>
	{/if}
</span>

<style>
	.logo {
		display: inline-flex;
		align-items: center;
		gap: 0.55em;

		/* Light variant */
		--duet-bg: #e1f3ec;
		--duet-ring: #1f8a69;
		--duet-heart: #e0445a;
		--duet-check: #1f8a69;
	}

	/* Dark variant: explicit dark theme, or "system" theme on a dark OS (mirrors tokens.css). */
	:global(:root[data-theme='dark']) .logo {
		--duet-bg: #1e1b2e;
		--duet-ring: #3dbb93;
		--duet-heart: #ffffff;
		--duet-check: #ffffff;
	}
	@media (prefers-color-scheme: dark) {
		:global(:root[data-theme='system']) .logo {
			--duet-bg: #1e1b2e;
			--duet-ring: #3dbb93;
			--duet-heart: #ffffff;
			--duet-check: #ffffff;
		}
	}

	.mark {
		flex-shrink: 0;
	}
	.bg {
		fill: var(--duet-bg);
	}
	.ring {
		stroke: var(--duet-ring);
	}
	.heart {
		fill: var(--duet-heart);
		stroke: var(--duet-bg);
	}
	.check {
		stroke: var(--duet-check);
	}
	.word {
		font-size: calc(var(--logo-size) * 0.72);
		font-weight: var(--weight-bold);
		letter-spacing: var(--tracking-tight);
		color: var(--text);
	}
</style>
