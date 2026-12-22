<script lang="ts">
	import { untrack } from 'svelte';
	import { page } from '$app/state';
	import Button from './ui/Button.svelte';
	import Icon from './ui/Icon.svelte';
	import { toasts } from './ui/toast.svelte';
	import { sentryFetch } from '#lib/sentryClient';
	import type { SentryConnectionSummary } from '#lib/sentryIssues';

	let { connections: initial }: { connections: SentryConnectionSummary[] } = $props();

	let connections = $state(untrack(() => initial));
	/** The connection being edited, or 'new' while adding one. */
	let editing = $state<string | null>(null);
	let orgSlug = $state('');
	let token = $state('');
	let installationId = $state('');
	let busy = $state(false);

	// Runs on the Sentry page. Leaves out the query string, which can hold search terms.
	const bookmarklet = $derived(
		`javascript:void window.open(${JSON.stringify(`${page.url.origin}/app/sentry?url=`)}+encodeURIComponent(location.origin+location.pathname))`
	);

	function edit(id: string | null) {
		editing = id;
		orgSlug = token = installationId = '';
	}

	async function send(url: string, init: RequestInit, done: string) {
		if (busy) return;
		busy = true;
		try {
			connections = (await sentryFetch<{ connections: SentryConnectionSummary[] }>(url, init)).connections;
			edit(null);
			toasts.success(done);
		} catch (e) {
			toasts.error((e as Error).message);
		} finally {
			busy = false;
		}
	}

	function save(e: SubmitEvent) {
		e.preventDefault();
		if (editing === 'new')
			send('/api/user/sentry', { method: 'POST', body: JSON.stringify({ orgSlug, token }) }, 'Sentry connected');
		else send(`/api/user/sentry/${editing}`, { method: 'PUT', body: JSON.stringify({ token, installationId }) }, 'Connection updated');
	}

	function remove(c: SentryConnectionSummary) {
		const effect = c.linkCount
			? ` Sentry will be unavailable on ${c.linkCount} project${c.linkCount === 1 ? '' : 's'} until an owner links ${c.linkCount === 1 ? 'it' : 'them'} again.`
			: '';
		if (!confirm(`Remove the connection to ${c.orgSlug}?${effect}`)) return;
		send(`/api/user/sentry/${c.id}`, { method: 'DELETE' }, 'Connection removed');
	}
</script>

{#snippet form(c?: SentryConnectionSummary)}
	<form onsubmit={save}>
		{#if !c}
			<label>
				<span>Organisation slug</span>
				<input bind:value={orgSlug} placeholder="acme, from acme.sentry.io" maxlength="100" autocapitalize="off" spellcheck="false" required />
			</label>
		{/if}
		{#if c?.kind === 'integration'}
			<label>
				<span>Installation ID</span>
				<input bind:value={installationId} class="mono" placeholder={c.linksBack ? 'Leave blank to keep the current one' : ''} maxlength="36" autocomplete="off" autocapitalize="off" spellcheck="false" />
			</label>
			<div class="help">
				<p>
					Shows tasks on the Sentry issue. While signed in to Sentry,
					<a href={c.installationsUrl} target="_blank" rel="noopener noreferrer">open your installations</a>, find the one
					whose app <code>slug</code> is your integration’s, and copy the <code>uuid</code> next to its
					<code>status</code> (not the one inside <code>app</code>). The integration needs Issue & Event: Read & Write.
				</p>
			</div>
		{/if}
		<label>
			<span>{c ? 'New token' : 'Token'}</span>
			<input
				bind:value={token}
				type="password"
				class="mono"
				placeholder={c?.kind === 'integration' ? 'Leave blank to keep the current one' : ''}
				autocomplete="new-password"
				maxlength="500"
				required={c?.kind !== 'integration'}
			/>
		</label>
		{#if c?.kind !== 'integration'}
			<div class="help">
				<p>
					<strong>Internal integration</strong> (recommended): in Sentry, go to Settings → Developer Settings and
					create one with Organization: Read, Project: Read and Issue & Event: Read & Write. Once it’s connected, you
					can also show tasks on the Sentry issue.
				</p>
				<p>
					<strong>Personal token</strong>: create one with the scopes <code>org:read</code>,
					<code>project:read</code> and <code>event:read</code>.
				</p>
			</div>
		{/if}
		<div class="actions">
			<Button variant="ghost" size="sm" onclick={() => edit(null)}>Cancel</Button>
			<Button
				variant="primary"
				size="sm"
				type="submit"
				loading={busy}
				disabled={c ? !token.trim() && !installationId.trim() : !token.trim() || !orgSlug.trim()}
			>
				{c ? 'Save' : 'Connect'}
			</Button>
		</div>
	</form>
{/snippet}

<div class="sentry">
	{#if connections.length}
		<ul>
			{#each connections as c (c.id)}
				<li>
					<div class="row">
						<div class="info">
							<span class="name">{c.orgSlug}</span>
							<span class="meta">
								{c.kind === 'integration' ? 'Internal integration' : 'Personal token'} ·
								{c.linksBack ? 'Tasks show on the Sentry issue' : 'Read only'} ·
								{c.linkCount} linked project{c.linkCount === 1 ? '' : 's'}
							</span>
							{#if c.kind === 'integration' && !c.linksBack}
								<span class="meta">
									To show tasks on Sentry issues too, edit this and add its installation ID.
								</span>
							{/if}
						</div>
						<button class="icon-btn" title="Edit" aria-label="Edit the connection to {c.orgSlug}" onclick={() => edit(editing === c.id ? null : c.id)}>
							<Icon name="pencil" size={15} />
						</button>
						<button class="icon-btn danger" title="Remove" aria-label="Remove {c.orgSlug}" onclick={() => remove(c)}>
							<Icon name="trash" size={15} />
						</button>
					</div>
					{#if editing === c.id}{@render form(c)}{/if}
				</li>
			{/each}
		</ul>
	{/if}

	{#if editing === 'new'}
		<div class="new">{@render form()}</div>
	{:else}
		<div><Button variant="secondary" size="sm" icon="plus" onclick={() => edit('new')}>Connect an organisation</Button></div>
	{/if}

	<div class="bookmarklet">
		<p>
			Drag this to your bookmarks bar, then click it on a Sentry issue to turn the issue into a task. You can also
			paste an issue’s link into a project’s “Add a task” box.
		</p>
		<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
		<a
			href={bookmarklet}
			class="mark"
			onclick={(e) => {
				e.preventDefault();
				toasts.info('Drag this to your bookmarks bar to use it');
			}}
		>
			<Icon name="star" size={14} /> Send to Duet
		</a>
	</div>
</div>

<style>
	.sentry {
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
	}
	ul {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}
	li,
	.new {
		padding: var(--space-3);
		border: 1px solid var(--border);
		border-radius: var(--radius-md);
	}
	.row {
		display: flex;
		align-items: center;
		gap: var(--space-2);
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
	.icon-btn {
		display: inline-flex;
		padding: 7px;
		border-radius: var(--radius-sm);
		color: var(--text-subtle);
	}
	.icon-btn:hover {
		background: var(--surface-hover);
		color: var(--text);
	}
	.icon-btn.danger:hover {
		background: var(--danger-soft);
		color: var(--danger);
	}
	form {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
	}
	li form {
		margin-top: var(--space-3);
	}
	label {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
		font-size: var(--text-sm);
		font-weight: var(--weight-medium);
	}
	input {
		background: var(--surface);
		border: 1px solid var(--border-strong);
		border-radius: var(--radius-md);
		padding: var(--space-2) var(--space-3);
		color: var(--text);
		font: inherit;
		font-weight: var(--weight-normal);
	}
	input.mono {
		font-family: var(--font-mono);
	}
	input:focus {
		outline: none;
		border-color: var(--accent);
		box-shadow: 0 0 0 3px var(--accent-ring);
	}
	.help {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		font-size: var(--text-xs);
		color: var(--text-muted);
	}
	.help a {
		color: var(--accent);
		text-decoration: underline;
	}
	.help code {
		font-family: var(--font-mono);
	}
	.actions {
		display: flex;
		justify-content: flex-end;
		gap: var(--space-2);
	}
	.bookmarklet {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-4);
		padding-top: var(--space-4);
		border-top: 1px solid var(--border-subtle);
		font-size: var(--text-sm);
		color: var(--text-muted);
	}
	.mark {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		flex-shrink: 0;
		padding: var(--space-2) var(--space-3);
		border: 1px dashed var(--border-strong);
		border-radius: var(--radius-md);
		color: var(--text);
		cursor: grab;
	}
	@media (max-width: 560px) {
		.bookmarklet {
			flex-direction: column;
			align-items: flex-start;
		}
	}
</style>
