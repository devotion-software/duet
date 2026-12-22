<script lang="ts">
	import { invalidateAll, goto } from '$app/navigation';
	import { enhance } from '$app/forms';
	import { authClient } from '#lib/auth-client';
	import { theme, THEMES, type Theme } from '#lib/theme.svelte';
	import { APP_STYLE_OPTIONS, PROJECT_COLORS } from '#lib/palette';
	import { sanitizeColor } from '#lib/color';
	import { FONT_PRESET_OPTIONS, GOOGLE_FONTS, fontStyle, isPreset, isValidFont } from '#lib/font';
	import type { AppStyle } from '#lib/types';
	import { confirmDelete } from '#lib/confirmDelete.svelte';
	import { Copied } from '#lib/copied.svelte';
	import { toasts } from '#lib/components/ui/toast.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Avatar from '#lib/components/ui/Avatar.svelte';
	import Icon, { type IconName } from '#lib/components/ui/Icon.svelte';
	import ListWidthField from '#lib/components/ListWidthField.svelte';
	import Select from '#lib/components/ui/Select.svelte';
	import SentryConnections from '#lib/components/SentryConnections.svelte';
	import { compressImage } from '#lib/compressImage';

	let { data, form } = $props();

	let name = $state(data.user.name ?? '');
	let savingName = $state(false);
	let avatarInput = $state<HTMLInputElement>();
	let avatarPreview = $state<string | null>(null);
	let uploadingAvatar = $state(false);
	let removingAvatar = $state(false);
	let addingPasskey = $state(false);
	let creatingApiKey = $state(false);
	let newApiKeyName = $state('');
	let newApiKeyUnlimited = $state(false);
	let newApiKeyMax = $state('120');
	let newApiKeyWindowAmount = $state('1');
	let newApiKeyWindowUnit = $state('minute');
	const RATE_LIMIT_UNIT_MS: Record<string, number> = {
		minute: 60_000,
		hour: 60 * 60_000,
		day: 24 * 60 * 60_000
	};
	const RATE_LIMIT_UNIT_OPTIONS = [
		{ value: 'minute', label: 'minute(s)' },
		{ value: 'hour', label: 'hour(s)' },
		{ value: 'day', label: 'day(s)' }
	];
	const newApiKeyWindowMs = $derived(
		Math.max(1, Number(newApiKeyWindowAmount) || 1) * RATE_LIMIT_UNIT_MS[newApiKeyWindowUnit]
	);
	/** Human-readable window, e.g. "minute", "3 hours", "day". */
	function formatWindow(ms: number): string {
		const units: [string, number][] = [
			['day', 24 * 60 * 60_000],
			['hour', 60 * 60_000],
			['minute', 60_000]
		];
		for (const [label, unitMs] of units) {
			if (ms % unitMs === 0) {
				const n = ms / unitMs;
				return n === 1 ? label : `${n} ${label}s`;
			}
		}
		const s = Math.round(ms / 1000);
		return s === 1 ? 'second' : `${s} seconds`;
	}
	const copiedKey = new Copied();

	async function copyNewApiKey(key: string) {
		await navigator.clipboard.writeText(key);
		copiedKey.mark(true);
	}
	let renamingId = $state<string | null>(null);
	let renameValue = $state('');
	let savingRename = $state(false);
	let listWidth = $state<number | null>(data.projectDefaults.listWidth);
	let countSubtasks = $state(data.projectDefaults.countSubtasks);
	let savingDefaults = $state(false);
	const defaultsChanged = $derived(
		listWidth !== data.projectDefaults.listWidth ||
			countSubtasks !== data.projectDefaults.countSubtasks
	);

	const THEME_META: Record<Theme, { label: string; icon: IconName }> = {
		system: { label: 'System', icon: 'monitor' },
		light: { label: 'Light', icon: 'sun' },
		dark: { label: 'Dark', icon: 'moon' }
	};

	// App-wide surface style, persisted on the account. Reflected on <html> during SSR,
	// so here we update the attribute directly for instant feedback and save in the background.
	let appStyle = $state<AppStyle>(data.appStyle);
	let savingStyle = $state(false);

	async function setStyle(next: AppStyle) {
		if (next === appStyle || savingStyle) return;
		const prev = appStyle;
		appStyle = next;
		document.documentElement.setAttribute('data-style', next);
		savingStyle = true;
		const { error } = await authClient.updateUser({ appStyle: next });
		savingStyle = false;
		if (error) {
			appStyle = prev;
			document.documentElement.setAttribute('data-style', prev);
			toasts.error(error.message ?? 'Could not save');
		} else {
			// Refresh layout data (e.g. the project glass flag) to match the new style.
			await invalidateAll();
		}
	}

	// Personal accent colour for the app chrome (outside any project, which has its own).
	let accentColor = $state<string | null>(data.user.accentColor ?? null);
	let savingAccent = $state(false);
	async function setAccentColor(next: string | null) {
		if (next === accentColor || savingAccent) return;
		const prev = accentColor;
		accentColor = next;
		savingAccent = true;
		const { error } = await authClient.updateUser({ accentColor: next ?? '' });
		savingAccent = false;
		if (error) {
			accentColor = prev;
			toasts.error(error.message ?? 'Could not save');
		} else await invalidateAll();
	}
	let accentText = $state(data.user.accentColor ?? '');
	const accentValid = $derived(accentText.trim() === '' || !!sanitizeColor(accentText));

	// Task-row density across the app.
	let density = $state<'comfortable' | 'compact'>(data.user.density === 'compact' ? 'compact' : 'comfortable');
	let savingDensity = $state(false);
	async function setDensity(next: 'comfortable' | 'compact') {
		if (next === density || savingDensity) return;
		const prev = density;
		density = next;
		savingDensity = true;
		const { error } = await authClient.updateUser({ density: next });
		savingDensity = false;
		if (error) {
			density = prev;
			toasts.error(error.message ?? 'Could not save');
		} else await invalidateAll();
	}

	// Typeface for the app chrome (sidebar, headers) — a preset or a custom family.
	let chromeFont = $state(data.user.chromeFont ?? 'sans');
	let chromeFontText = $state(isPreset(data.user.chromeFont ?? 'sans') ? '' : (data.user.chromeFont ?? ''));
	let savingChromeFont = $state(false);
	const chromeFontValid = $derived(chromeFontText.trim() === '' || isValidFont(chromeFontText));
	async function saveChromeFont(next: string) {
		if (next === chromeFont || savingChromeFont) return;
		const prev = chromeFont;
		chromeFont = next;
		savingChromeFont = true;
		const { error } = await authClient.updateUser({ chromeFont: next });
		savingChromeFont = false;
		if (error) {
			chromeFont = prev;
			toasts.error(error.message ?? 'Could not save');
		} else await invalidateAll();
	}
	function pickChromeFontPreset(value: string) {
		chromeFontText = '';
		saveChromeFont(value);
	}
	function onChromeFontInput(value: string) {
		chromeFontText = value;
		const trimmed = value.trim();
		if (trimmed && isValidFont(trimmed)) saveChromeFont(trimmed.replace(/\s+/g, ' '));
	}

	async function saveName() {
		const n = name.trim();
		if (!n || n === data.user.name || savingName) return;
		savingName = true;
		const { error } = await authClient.updateUser({ name: n });
		savingName = false;
		if (error) toasts.error(error.message ?? 'Could not save');
		else {
			toasts.success('Name updated');
			await invalidateAll();
		}
	}

	async function onAvatarFile(e: Event) {
		const input = e.currentTarget as HTMLInputElement;
		let file = input.files?.[0];
		input.value = '';
		if (!file) return;
		if (!file.type.startsWith('image/')) {
			toasts.error('Choose an image file');
			return;
		}
		const MAX_AVATAR_BYTES = 2 * 1024 * 1024;
		if (file.size > MAX_AVATAR_BYTES) {
			try {
				file = await compressImage(file, MAX_AVATAR_BYTES);
			} catch {
				toasts.error('Could not shrink that image — try a smaller one');
				return;
			}
			if (file.size > MAX_AVATAR_BYTES) {
				toasts.error('Images must be under 2MB');
				return;
			}
		}
		uploadingAvatar = true;
		avatarPreview = URL.createObjectURL(file);
		const formData = new FormData();
		formData.set('avatar', file);
		const res = await fetch('/api/user/avatar', { method: 'POST', body: formData });
		uploadingAvatar = false;
		URL.revokeObjectURL(avatarPreview);
		avatarPreview = null;
		if (!res.ok) {
			const body = await res.json().catch(() => null);
			toasts.error(body?.message ?? 'Could not upload image');
			return;
		}
		toasts.success('Profile picture updated');
		await invalidateAll();
	}

	async function removeAvatar() {
		if (removingAvatar) return;
		removingAvatar = true;
		const res = await fetch('/api/user/avatar', { method: 'DELETE' });
		removingAvatar = false;
		if (!res.ok) {
			toasts.error('Could not remove image');
			return;
		}
		await invalidateAll();
	}

	async function addPasskey() {
		if (addingPasskey) return;
		addingPasskey = true;
		const res = await authClient.passkey.addPasskey({
			name: `${navigatorLabel()} · ${new Date().toLocaleDateString()}`
		});
		addingPasskey = false;
		if (res?.error) {
			toasts.error(res.error.message ?? 'Could not add passkey');
		} else {
			toasts.success('Passkey added');
			await invalidateAll();
		}
	}

	function startRename(pk: { id: string; name: string | null }) {
		renamingId = pk.id;
		renameValue = pk.name ?? '';
	}

	async function saveRename(pk: { id: string; name: string | null }) {
		const n = renameValue.trim();
		if (savingRename || renamingId !== pk.id) return;
		if (!n || n === pk.name) {
			renamingId = null;
			return;
		}
		savingRename = true;
		const res = await authClient.passkey.updatePasskey({ id: pk.id, name: n });
		savingRename = false;
		if (res?.error) toasts.error(res.error.message ?? 'Could not rename');
		else {
			renamingId = null;
			toasts.success('Passkey renamed');
			await invalidateAll();
		}
	}

	function startRenameKey(k: { id: string; name: string | null }) {
		renamingId = k.id;
		renameValue = k.name ?? '';
	}

	async function saveRenameKey(k: { id: string; name: string | null }) {
		const n = renameValue.trim();
		if (savingRename || renamingId !== k.id) return;
		if (!n || n === k.name) {
			renamingId = null;
			return;
		}
		savingRename = true;
		const body = new FormData();
		body.set('keyId', k.id);
		body.set('name', n);
		const res = await fetch('?/renameApiKey', { method: 'POST', body });
		savingRename = false;
		renamingId = null;
		if (!res.ok) toasts.error('Could not rename key');
		else {
			toasts.success('Key renamed');
			await invalidateAll();
		}
	}

	async function removePasskey(id: string) {
		if (!confirm('Remove this passkey?')) return;
		const res = await authClient.passkey.deletePasskey({ id });
		if (res?.error) toasts.error(res.error.message ?? 'Could not remove');
		else {
			toasts.success('Passkey removed');
			await invalidateAll();
		}
	}

	async function signOut() {
		await authClient.signOut();
		await goto('/');
	}

	function navigatorLabel() {
		if (typeof navigator === 'undefined') return 'Device';
		const ua = navigator.userAgent;
		if (/Mac/.test(ua)) return 'Mac';
		if (/Windows/.test(ua)) return 'Windows';
		if (/iPhone|iPad/.test(ua)) return 'iOS';
		if (/Android/.test(ua)) return 'Android';
		return 'Device';
	}
</script>

<svelte:head><title>Settings · Duet</title></svelte:head>

<div class="settings">
	<header class="s-head">
		<a href="/app" class="back"><Icon name="chevron-left" size={16} /> Back</a>
		<h1>Settings</h1>
	</header>

	<!-- Profile -->
	<section class="card">
		<div class="card-head">
			<span class="card-icon"><Icon name="user" size={16} /></span>
			<div>
				<h2>Profile</h2>
				<p>How you appear across your projects.</p>
			</div>
		</div>
		<div class="profile">
			<div class="avatar-edit">
				<Avatar
					name={data.user.name}
					email={data.user.email}
					image={avatarPreview ?? data.user.image}
					size={56}
				/>
				<div class="avatar-actions">
					<Button
						variant="ghost"
						size="sm"
						icon="upload"
						loading={uploadingAvatar}
						onclick={() => avatarInput?.click()}
					>
						Upload
					</Button>
					{#if data.user.image}
						<Button variant="ghost" size="sm" loading={removingAvatar} onclick={removeAvatar}>
							Remove
						</Button>
					{/if}
				</div>
				<input
					bind:this={avatarInput}
					type="file"
					accept="image/*"
					hidden
					onchange={onAvatarFile}
				/>
			</div>
			<div class="pfields">
				<label class="field">
					<span>Display name</span>
					<div class="name-row">
						<input bind:value={name} placeholder="Your name" maxlength="80" />
						<Button
							variant="secondary"
							size="sm"
							loading={savingName}
							disabled={!name.trim() || name.trim() === data.user.name}
							onclick={saveName}
						>
							Save
						</Button>
					</div>
				</label>
				<div class="field">
					<span>Email</span>
					<div class="readonly" title="Your email can't be changed">
						<Icon name="lock" size={14} />
						<span class="readonly-value">{data.user.email}</span>
					</div>
					<p class="hint">Used to sign in, so it can't be changed.</p>
				</div>
			</div>
		</div>
	</section>

	<!-- Account -->
	<section class="card">
		<div class="card-head">
			<span class="card-icon"><Icon name="lock" size={16} /></span>
			<div>
				<h2>Account</h2>
				<p>Sign-in methods connected to {data.user.email}.</p>
			</div>
		</div>
		<div class="providers">
			<span class="prov"><Icon name="mail" size={15} /> Email code</span>
			{#if data.providers.includes('github')}
				<span class="prov"><Icon name="github" size={15} /> GitHub</span>
			{/if}
			{#if data.passkeys.length}
				<span class="prov"><Icon name="key" size={15} /> Passkey</span>
			{/if}
		</div>
		<div class="signout">
			<Button variant="outline" icon="logout" onclick={signOut}>Sign out</Button>
		</div>
	</section>

	<!-- Appearance -->
	<section class="card">
		<div class="card-head">
			<span class="card-icon"><Icon name="palette" size={16} /></span>
			<div>
				<h2>Appearance</h2>
				<p>Choose how Duet looks and behaves on this device.</p>
			</div>
		</div>
		<div class="theme-grid">
			{#each THEMES as t (t)}
				<button class="theme-opt" class:sel={theme.value === t} onclick={() => theme.set(t)}>
					<span class="theme-icon"><Icon name={THEME_META[t].icon} size={18} /></span>
					{THEME_META[t].label}
					{#if theme.value === t}<span class="theme-check"><Icon name="check" size={14} /></span>{/if}
				</button>
			{/each}
		</div>
		<div class="field style-field">
			<span>Project style</span>
			<p class="field-hint">One surface treatment for every project, saved to your account.</p>
			<div class="segmented">
				{#each APP_STYLE_OPTIONS as s (s.value)}
					<button
						type="button"
						class="seg style-seg"
						class:sel={appStyle === s.value}
						disabled={savingStyle}
						onclick={() => setStyle(s.value)}
					>
						<span class="style-swatch {s.value}"></span>
						{s.label}
					</button>
				{/each}
			</div>
		</div>
		<div class="field spaced">
			<span>Accent colour</span>
			<p class="field-hint">Colours the sidebar and buttons outside of any project.</p>
			<div class="swatches">
				{#each PROJECT_COLORS as c (c)}
					<button
						type="button"
						class="swatch"
						class:sel={accentColor === c}
						style="background: {c}"
						disabled={savingAccent}
						aria-label={c}
						onclick={() => setAccentColor(c)}
					></button>
				{/each}
				<label class="custom-swatch" title="Current colour · click to pick">
					<input
						type="color"
						value={accentColor && sanitizeColor(accentColor) ? accentColor : '#6366f1'}
						disabled={savingAccent}
						oninput={(e) => setAccentColor(e.currentTarget.value)}
					/>
					<span style="background: {accentColor || 'var(--accent)'}"></span>
				</label>
				<Button variant="ghost" size="sm" disabled={savingAccent || !accentColor} onclick={() => setAccentColor(null)}>
					Default
				</Button>
			</div>
		</div>
		<div class="field spaced">
			<span>App font</span>
			<p class="field-hint">Typeface for the sidebar and headers, outside of any project.</p>
			<div class="segmented">
				{#each FONT_PRESET_OPTIONS as f (f.value)}
					<button
						type="button"
						class="seg"
						class:sel={chromeFont === f.value}
						style={fontStyle(f.value)}
						disabled={savingChromeFont}
						onclick={() => pickChromeFontPreset(f.value)}
					>
						{f.label}
					</button>
				{/each}
			</div>
			<div class="font-text" class:invalid={!chromeFontValid}>
				<input
					type="text"
					value={chromeFontText}
					list="settings-google-fonts"
					spellcheck="false"
					autocapitalize="off"
					autocomplete="off"
					placeholder="Any font name — Google Fonts or one you have installed"
					aria-label="Custom app font family"
					oninput={(e) => onChromeFontInput(e.currentTarget.value)}
				/>
				{#if chromeFontText.trim()}
					<span class="font-status">{chromeFontValid ? 'Valid' : 'Invalid'}</span>
				{/if}
			</div>
			<datalist id="settings-google-fonts">
				{#each GOOGLE_FONTS as g (g)}
					<option value={g}></option>
				{/each}
			</datalist>
		</div>
		<div class="field spaced">
			<span>Density</span>
			<p class="field-hint">How much breathing room task rows get.</p>
			<div class="segmented">
				<button
					type="button"
					class="seg"
					class:sel={density === 'comfortable'}
					disabled={savingDensity}
					onclick={() => setDensity('comfortable')}
				>
					Comfortable
				</button>
				<button
					type="button"
					class="seg"
					class:sel={density === 'compact'}
					disabled={savingDensity}
					onclick={() => setDensity('compact')}
				>
					Compact
				</button>
			</div>
		</div>
		<div class="divider"></div>
		<label class="check">
			<input
				type="checkbox"
				checked={confirmDelete.value}
				onchange={(e) => confirmDelete.set(e.currentTarget.checked)}
			/>
			Ask before deleting a task
		</label>
	</section>

	<!-- Project defaults -->
	<section class="card">
		<div class="card-head">
			<span class="card-icon"><Icon name="folder" size={16} /></span>
			<div>
				<h2>Projects</h2>
				<p>Defaults for projects whose settings are left on Default.</p>
			</div>
		</div>
		<form
			method="POST"
			action="?/saveProjectDefaults"
			class="pdefaults"
			use:enhance={() => {
				savingDefaults = true;
				return async ({ result, update }) => {
					savingDefaults = false;
					if (result.type === 'success') toasts.success('Project defaults saved');
					else if (result.type === 'failure')
						toasts.error((result.data?.message as string) ?? 'Could not save');
					await update({ reset: false });
				};
			}}
		>
			<input type="hidden" name="listWidth" value={listWidth ?? 0} />
			<input type="hidden" name="countSubtasks" value={countSubtasks} />
			<div class="field">
				<label for="default-width">List width</label>
				<ListWidthField id="default-width" bind:value={listWidth} />
			</div>
			<div class="field">
				<span>Sidebar task count</span>
				<div class="segmented">
					{#each [{ value: false, label: 'Top-level tasks' }, { value: true, label: 'All tasks' }] as opt (opt.label)}
						<button
							type="button"
							class="seg"
							class:sel={countSubtasks === opt.value}
							onclick={() => (countSubtasks = opt.value)}
						>
							{opt.label}
						</button>
					{/each}
				</div>
			</div>
			<div>
				<Button
					variant="secondary"
					size="sm"
					type="submit"
					loading={savingDefaults}
					disabled={!defaultsChanged}
				>
					Save
				</Button>
			</div>
		</form>
	</section>

	<!-- Passkeys -->
	<section class="card span-2" id="passkeys">
		<div class="card-head row-between">
			<div class="card-head-main">
				<span class="card-icon"><Icon name="key" size={16} /></span>
				<div>
					<h2>Passkeys</h2>
					<p>Sign in instantly with Face ID, Touch ID or a security key.</p>
				</div>
			</div>
			<Button variant="primary" size="sm" icon="key" loading={addingPasskey} onclick={addPasskey}>
				Add passkey
			</Button>
		</div>
		{#if data.passkeys.length === 0}
			<div class="empty-list">
				<Icon name="key" size={22} />
				<p>No passkeys yet. Add one to skip the email code next time.</p>
			</div>
		{:else}
			<ul class="pk-list">
				{#each data.passkeys as pk (pk.id)}
					<li class="pk">
						<span class="pk-icon"><Icon name="key" size={16} /></span>
						<div class="pk-info">
							{#if renamingId === pk.id}
								<!-- svelte-ignore a11y_autofocus -->
								<input
									class="pk-rename"
									bind:value={renameValue}
									maxlength="80"
									aria-label="Passkey name"
									autofocus
									disabled={savingRename}
									onkeydown={(e) => {
										if (e.key === 'Enter') saveRename(pk);
										else if (e.key === 'Escape') renamingId = null;
									}}
									onblur={() => saveRename(pk)}
								/>
							{:else}
								<span class="pk-name">{pk.name || 'Passkey'}</span>
							{/if}
							<span class="pk-meta">
								{pk.deviceType === 'singleDevice' ? 'This device' : 'Synced'} · Added
								{new Date(pk.createdAt ?? Date.now()).toLocaleDateString()}
							</span>
						</div>
						{#if renamingId !== pk.id}
							<button class="pk-action" onclick={() => startRename(pk)} aria-label="Rename passkey">
								<Icon name="pencil" size={15} />
							</button>
						{/if}
						<button class="pk-action pk-remove" onclick={() => removePasskey(pk.id)} aria-label="Remove passkey">
							<Icon name="trash" size={15} />
						</button>
					</li>
				{/each}
			</ul>
		{/if}
	</section>

	<!-- Sentry -->
	<section class="card span-2" id="sentry">
		<div class="card-head">
			<span class="card-icon"><Icon name="alert-circle" size={16} /></span>
			<div>
				<h2>Sentry</h2>
				<p>See Sentry issues on the projects you own, and turn them into tasks.</p>
			</div>
		</div>
		<SentryConnections connections={data.sentryConnections} />
	</section>

	<!-- API keys -->
	<section class="card span-2" id="api-keys">
		<div class="card-head row-between">
			<div class="card-head-main">
				<span class="card-icon"><Icon name="sparkles" size={16} /></span>
				<div>
					<h2>API keys</h2>
					<p>For scripts and MCP tools (like Claude Code) calling Duet over the API.</p>
				</div>
			</div>
		</div>

		{#if form?.newKey}
			<div class="new-key-reveal">
				<p>
					<strong>{form.newKeyName}</strong> — copy this now, it won't be shown again:
				</p>
				<div class="new-key-row">
					<code class="new-key-value">{form.newKey}</code>
					<button
						type="button"
						class="pk-action new-key-copy"
						aria-label="Copy key"
						title="Copy key"
						onclick={() => copyNewApiKey(form.newKey)}
					>
						<Icon name={copiedKey.icon(true)} size={15} />
					</button>
				</div>
			</div>
		{/if}

		<form
			method="POST"
			action="?/createApiKey"
			class="pdefaults api-key-form"
			use:enhance={() => {
				creatingApiKey = true;
				return async ({ result, update }) => {
					creatingApiKey = false;
					if (result.type === 'failure') toasts.error((result.data?.message as string) ?? 'Could not create key');
					newApiKeyName = '';
					await update();
				};
			}}
		>
			<div class="field">
				<label for="new-key-name">Name</label>
				<input
					id="new-key-name"
					name="name"
					type="text"
					class="key-name-input"
					placeholder="e.g. Claude Code"
					bind:value={newApiKeyName}
					maxlength="80"
				/>
			</div>
			<div class="field rate-limit-field">
				<span>Rate limit</span>
				<label class="check unlimited-check">
					<input type="checkbox" bind:checked={newApiKeyUnlimited} />
					No limit
				</label>
				{#if !newApiKeyUnlimited}
					<div class="rate-limit-row">
						<input type="hidden" name="rateLimitMax" value={newApiKeyMax} />
						<input type="hidden" name="rateLimitWindowMs" value={newApiKeyWindowMs} />
						<input
							type="number"
							min="1"
							step="1"
							class="rate-limit-count"
							aria-label="Number of requests"
							bind:value={newApiKeyMax}
						/>
						<span>requests every</span>
						<input
							type="number"
							min="1"
							step="1"
							class="rate-limit-count"
							aria-label="Window amount"
							bind:value={newApiKeyWindowAmount}
						/>
						<Select
							options={RATE_LIMIT_UNIT_OPTIONS}
							bind:value={newApiKeyWindowUnit}
							size="sm"
							searchable={false}
							aria-label="Window unit"
						/>
					</div>
				{/if}
			</div>
			<div>
				<Button variant="primary" size="sm" type="submit" loading={creatingApiKey} icon="plus">
					Create key
				</Button>
			</div>
		</form>

		{#if data.apiKeys.length === 0}
			<div class="empty-list">
				<Icon name="sparkles" size={22} />
				<p>No API keys yet.</p>
			</div>
		{:else}
			<ul class="pk-list">
				{#each data.apiKeys as k (k.id)}
					<li class="pk">
						<span class="pk-icon"><Icon name="sparkles" size={16} /></span>
						<div class="pk-info">
							{#if renamingId === k.id}
								<!-- svelte-ignore a11y_autofocus -->
								<input
									class="pk-rename"
									bind:value={renameValue}
									maxlength="80"
									aria-label="API key name"
									autofocus
									disabled={savingRename}
									onkeydown={(e) => {
										if (e.key === 'Enter') saveRenameKey(k);
										else if (e.key === 'Escape') renamingId = null;
									}}
									onblur={() => saveRenameKey(k)}
								/>
							{:else}
								<span class="pk-name">{k.name || 'Untitled key'}</span>
							{/if}
							<span class="pk-meta">
								{k.start ? `${k.start}…` : ''} · Created {new Date(k.createdAt).toLocaleDateString()}
								{#if k.lastRequest}
									· Last used {new Date(k.lastRequest).toLocaleDateString()}
								{/if}
								·
								{#if k.rateLimitEnabled && k.rateLimitMax && k.rateLimitTimeWindow}
									{k.rateLimitMax} / {formatWindow(k.rateLimitTimeWindow)}
								{:else}
									No limit
								{/if}
							</span>
						</div>
						{#if renamingId !== k.id}
							<button class="pk-action" onclick={() => startRenameKey(k)} aria-label="Rename key">
								<Icon name="pencil" size={15} />
							</button>
						{/if}
						<form
							method="POST"
							action="?/revokeApiKey"
							use:enhance={() => {
								return async ({ result, update }) => {
									if (result.type === 'failure')
										toasts.error((result.data?.message as string) ?? 'Could not revoke key');
									else toasts.success('Key revoked');
									await update();
								};
							}}
						>
							<input type="hidden" name="keyId" value={k.id} />
							<button
								type="submit"
								class="pk-action pk-remove"
								aria-label="Revoke key"
								onclick={(e) => {
									if (!confirm(`Revoke "${k.name || 'this key'}"? Anything using it will stop working.`))
										e.preventDefault();
								}}
							>
								<Icon name="trash" size={15} />
							</button>
						</form>
					</li>
				{/each}
			</ul>
		{/if}
	</section>
</div>

<style>
	.settings {
		max-width: 1040px;
		width: 100%;
		margin: 0 auto;
		padding: var(--space-8) var(--space-6) var(--space-16);
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		align-items: start;
		gap: var(--space-5);
	}
	.s-head {
		grid-column: 1 / -1;
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
		margin-bottom: var(--space-2);
	}
	.card.span-2 {
		grid-column: 1 / -1;
	}
	.back {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		color: var(--text-muted);
		font-size: var(--text-sm);
		width: fit-content;
	}
	.back:hover {
		color: var(--text);
	}
	.s-head h1 {
		font-size: var(--text-2xl);
	}
	.card {
		background: var(--surface);
		border: 1px solid var(--border);
		border-radius: var(--radius-lg);
		padding: var(--space-5);
		box-shadow: var(--shadow-xs);
	}
	.card-head {
		display: flex;
		align-items: flex-start;
		gap: var(--space-3);
		margin-bottom: var(--space-5);
	}
	.card-head.row-between {
		flex-direction: row;
		justify-content: space-between;
		flex-wrap: wrap;
	}
	.card-head-main {
		display: flex;
		align-items: flex-start;
		gap: var(--space-3);
	}
	.card-icon {
		display: grid;
		place-items: center;
		flex-shrink: 0;
		width: 32px;
		height: 32px;
		border-radius: var(--radius-md);
		background: var(--accent-soft);
		color: var(--accent-text);
	}
	.card-head h2 {
		font-size: var(--text-md);
		font-weight: var(--weight-semibold);
	}
	.card-head p {
		color: var(--text-muted);
		font-size: var(--text-sm);
		margin-top: 2px;
	}
	.divider {
		height: 1px;
		background: var(--border-subtle);
		margin: var(--space-4) 0;
	}
	.profile {
		display: flex;
		gap: var(--space-4);
		align-items: flex-start;
	}
	.pfields {
		flex: 1;
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
		min-width: 0;
	}
	.avatar-edit {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: var(--space-2);
		flex-shrink: 0;
	}
	.avatar-actions {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
	}
	.field {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}
	.field > span,
	.field > label {
		font-size: var(--text-sm);
		font-weight: var(--weight-medium);
		color: var(--text-muted);
	}
	.name-row {
		display: flex;
		gap: var(--space-2);
	}
	.field input {
		flex: 1;
		min-width: 0;
		background: var(--surface);
		border: 1px solid var(--border-strong);
		border-radius: var(--radius-md);
		padding: 0 var(--space-3);
		height: 38px;
		color: var(--text);
	}
	.field input:focus {
		outline: none;
		border-color: var(--accent);
		box-shadow: 0 0 0 3px var(--accent-ring);
	}
	.readonly {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		height: 38px;
		padding: 0 var(--space-3);
		border: 1px dashed var(--border-strong);
		border-radius: var(--radius-md);
		background: var(--surface-inset);
		color: var(--text-muted);
		cursor: default;
	}
	.readonly-value {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.hint {
		margin: 0;
		font-size: var(--text-xs);
		color: var(--text-muted);
	}
	.pdefaults {
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
	}
	.segmented {
		display: inline-flex;
		width: fit-content;
		background: var(--surface-inset);
		border-radius: var(--radius-md);
		padding: 3px;
		gap: 2px;
	}
	.seg {
		padding: var(--space-2) var(--space-4);
		font-size: var(--text-sm);
		font-weight: var(--weight-medium);
		color: var(--text-muted);
		border-radius: var(--radius-sm);
		transition: all var(--transition-fast);
	}
	.seg:hover {
		color: var(--text);
	}
	.seg.sel {
		background: var(--surface-raised);
		color: var(--text);
		box-shadow: var(--shadow-xs);
	}
	.style-seg {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
	}
	/* Mirrors the real .project-tile treatment for each style, so the options
	   are distinguishable at a glance instead of four identical-looking labels. */
	.style-swatch {
		width: 16px;
		height: 16px;
		flex-shrink: 0;
		border-radius: var(--radius-sm);
	}
	.style-swatch.soft {
		background: var(--accent-gradient, var(--accent-soft));
	}
	.style-swatch.solid {
		background: var(--accent-gradient, var(--accent));
		box-shadow: inset 0 -1px 0 rgb(0 0 0 / 0.12);
	}
	.style-swatch.outline {
		background: var(--accent-gradient, var(--surface));
		box-shadow: inset 0 0 0 1.5px var(--accent);
	}
	.style-swatch.glass {
		background: var(
			--accent-gradient,
			linear-gradient(
				145deg,
				color-mix(in oklab, var(--accent) 26%, var(--surface)),
				color-mix(in oklab, var(--accent) 6%, var(--surface))
			)
		);
		box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--accent) 22%, transparent);
	}
	.style-field,
	.spaced {
		margin-top: var(--space-5);
	}
	.field-hint {
		margin-top: -2px;
		font-size: var(--text-xs);
		color: var(--text-muted);
		font-weight: var(--weight-normal);
	}
	.swatches {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2);
	}
	.swatch {
		width: 26px;
		height: 26px;
		border-radius: var(--radius-full);
		box-shadow: 0 0 0 1px var(--border-strong);
		transition: transform var(--transition-fast);
	}
	.swatch:hover:not(:disabled) {
		transform: scale(1.12);
	}
	.swatch.sel {
		box-shadow:
			0 0 0 2px var(--surface),
			0 0 0 4px var(--accent);
	}
	.custom-swatch {
		position: relative;
		flex-shrink: 0;
		width: 26px;
		height: 26px;
		cursor: pointer;
	}
	.custom-swatch input {
		position: absolute;
		inset: 0;
		opacity: 0;
		cursor: pointer;
	}
	.custom-swatch span {
		display: block;
		width: 26px;
		height: 26px;
		border-radius: var(--radius-full);
		box-shadow: 0 0 0 1px var(--border-strong);
	}
	.font-text {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		margin-top: var(--space-2);
	}
	.font-text input {
		flex: 1;
		min-width: 0;
		background: var(--surface);
		border: 1px solid var(--border-strong);
		border-radius: var(--radius-md);
		padding: var(--space-2) var(--space-3);
		color: var(--text);
		font-size: var(--text-sm);
		box-shadow: var(--shadow-xs);
	}
	.font-text input:focus {
		outline: none;
		border-color: var(--accent);
		box-shadow: 0 0 0 3px var(--accent-ring);
	}
	.font-text.invalid input {
		border-color: var(--danger);
	}
	.font-status {
		flex-shrink: 0;
		font-size: var(--text-xs);
		font-weight: var(--weight-medium);
		color: var(--success);
	}
	.font-text.invalid .font-status {
		color: var(--danger);
	}
	.check {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		margin-top: var(--space-4);
		font-size: var(--text-sm);
		cursor: pointer;
	}
	.check input {
		accent-color: var(--accent);
	}
	.theme-grid {
		display: grid;
		grid-template-columns: repeat(3, 1fr);
		gap: var(--space-3);
	}
	.theme-opt {
		position: relative;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-4);
		border: 1px solid var(--border-strong);
		border-radius: var(--radius-md);
		color: var(--text-muted);
		font-size: var(--text-sm);
		font-weight: var(--weight-medium);
		transition: all var(--transition-fast);
	}
	.theme-opt:hover {
		background: var(--surface-hover);
		color: var(--text);
	}
	.theme-opt.sel {
		border-color: var(--accent);
		background: var(--accent-soft);
		color: var(--accent-text);
	}
	.theme-icon {
		display: inline-flex;
	}
	.theme-check {
		position: absolute;
		top: var(--space-2);
		right: var(--space-2);
		color: var(--accent);
	}
	.empty-list {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-6);
		color: var(--text-subtle);
		text-align: center;
		font-size: var(--text-sm);
	}
	.pk-list {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}
	.pk {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		padding: var(--space-3);
		border: 1px solid var(--border);
		border-radius: var(--radius-md);
	}
	.pk-icon {
		display: grid;
		place-items: center;
		width: 34px;
		height: 34px;
		background: var(--accent-soft);
		color: var(--accent-text);
		border-radius: var(--radius-sm);
	}
	.pk-info {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
	}
	.pk-rename {
		font-size: var(--text-sm);
		font-weight: var(--weight-medium);
		background: var(--surface);
		border: 1px solid var(--border-strong);
		border-radius: var(--radius-sm);
		padding: 2px var(--space-2);
		margin-left: calc(-1 * var(--space-2) - 1px);
		color: var(--text);
	}
	.pk-rename:focus {
		outline: none;
		border-color: var(--accent);
		box-shadow: 0 0 0 3px var(--accent-ring);
	}
	.pk-name {
		font-size: var(--text-sm);
		font-weight: var(--weight-medium);
	}
	.pk-meta {
		font-size: var(--text-xs);
		color: var(--text-subtle);
	}
	.pk-action {
		display: inline-flex;
		padding: 7px;
		border-radius: var(--radius-sm);
		color: var(--text-subtle);
	}
	.pk-action:hover {
		background: var(--surface-hover);
		color: var(--text);
	}
	.pk-remove:hover {
		background: var(--danger-soft);
		color: var(--danger);
	}
	.new-key-reveal {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		padding: var(--space-3);
		margin-bottom: var(--space-3);
		border: 1px solid var(--accent);
		border-radius: var(--radius-md);
		background: var(--accent-soft);
		font-size: var(--text-sm);
	}
	.new-key-row {
		display: flex;
		align-items: stretch;
		gap: var(--space-2);
	}
	.new-key-value {
		flex: 1;
		min-width: 0;
		font-family: var(--font-mono, monospace);
		font-size: var(--text-sm);
		word-break: break-all;
		padding: var(--space-2);
		background: var(--surface);
		border-radius: var(--radius-sm);
	}
	.new-key-copy {
		flex-shrink: 0;
		align-self: center;
	}
	.api-key-form {
		margin-bottom: var(--space-5);
	}
	.field input.key-name-input {
		height: auto;
		padding: var(--space-3);
	}
	.unlimited-check {
		margin-top: 0;
	}
	.rate-limit-field .check input {
		width: auto;
		height: auto;
		flex: none;
		background: none;
		border: none;
		padding: 0;
	}
	.rate-limit-row {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: var(--space-2);
		font-size: var(--text-sm);
		color: var(--text-muted);
	}
	.rate-limit-count {
		width: 72px;
		flex: none;
	}
	.providers {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
		margin-bottom: var(--space-4);
	}
	.prov {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		padding: var(--space-2) var(--space-3);
		background: var(--surface-inset);
		border-radius: var(--radius-full);
		font-size: var(--text-sm);
		color: var(--text-muted);
	}
	.signout {
		border-top: 1px solid var(--border-subtle);
		padding-top: var(--space-4);
	}

	@media (max-width: 820px) {
		.settings {
			grid-template-columns: minmax(0, 1fr);
			max-width: 680px;
		}
	}

	@media (max-width: 560px) {
		.theme-grid {
			grid-template-columns: 1fr;
		}
		.profile {
			flex-direction: column;
		}
	}
</style>
