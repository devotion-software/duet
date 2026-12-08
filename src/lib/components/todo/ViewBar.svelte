<script lang="ts">
	import Icon from '#lib/components/ui/Icon.svelte';
	import {
		DEADLINE_BUCKETS,
		FILTER_LABELS,
		GROUP_LABELS,
		SORT_LABELS,
		defaultView,
		emptyFilter,
		filterCount,
		isManualSort,
		parseView,
		viewsEqual,
		type FilterField,
		type GroupKey,
		type SortKey,
		type ViewState
	} from '#lib/todoView';
	import {
		SIZES,
		SIZE_META,
		TASK_STATUSES,
		TASK_STATUS_META,
		URGENCIES,
		URGENCY_META,
		type Category,
		type Member,
		type SavedView,
		type Tag
	} from '#lib/types';

	interface Props {
		view: ViewState;
		categories: Category[];
		tags: Tag[];
		members: Member[];
		savedViews?: SavedView[];
		onSaveView?: (name: string, global: boolean) => Promise<unknown>;
		onUpdateView?: (id: string) => Promise<void>;
		onSetGlobal?: (id: string, global: boolean) => Promise<void>;
		onDeleteView?: (id: string) => Promise<void>;
	}
	let {
		view = $bindable(),
		categories,
		tags,
		members,
		savedViews = [],
		onSaveView,
		onUpdateView,
		onSetGlobal,
		onDeleteView
	}: Props = $props();

	let popover = $state<'sort' | 'group' | 'filter' | 'views' | null>(null);
	function toggle(p: typeof popover) {
		popover = popover === p ? null : p;
	}

	type Option = { value: string; label: string; color?: string };
	const options = $derived<Record<FilterField, Option[]>>({
		statuses: TASK_STATUSES.map((s) => ({ value: s, label: TASK_STATUS_META[s].label })),
		categories: [
			...categories.map((c) => ({ value: c.id, label: c.name, color: c.color })),
			{ value: '', label: 'No category' }
		],
		tags: [...tags.map((t) => ({ value: t.id, label: t.name, color: t.color })), { value: '', label: 'No tags' }],
		assignees: [
			...members.map((m) => ({ value: m.userId, label: m.name || m.email })),
			{ value: '', label: 'Unassigned' }
		],
		deadlines: DEADLINE_BUCKETS.map((b) => ({ value: b.key, label: b.label, color: b.color || undefined })),
		urgencies: [
			...[...URGENCIES].reverse().map((u) => ({ value: u, label: URGENCY_META[u].label, color: URGENCY_META[u].color })),
			{ value: '', label: 'No urgency' }
		],
		sizes: [...SIZES.map((s) => ({ value: s, label: SIZE_META[s].full })), { value: '', label: 'No size' }]
	});
	const FIELDS = Object.keys(FILTER_LABELS) as FilterField[];

	const activeFilters = $derived(filterCount(view.filter));
	/** One chip per active filter value, labelled from the current options. */
	const chips = $derived(
		FIELDS.flatMap((field) =>
			view.filter[field].map((value) => ({
				field,
				value,
				not: view.exclude.includes(field),
				label: options[field].find((o) => o.value === value)?.label ?? 'Unknown'
			}))
		)
	);
	const customised = $derived(
		!isManualSort(view.sort) || view.reverse || view.group !== 'none' || activeFilters > 0
	);
	// "Urgency, then Size" — the active sort keys in priority order.
	const sortSummary = $derived(view.sort.map((k) => SORT_LABELS[k]).join(', '));

	/** Toggling a key adds it to the end of the priority list, or removes it if already there. */
	function toggleSort(key: SortKey) {
		if (key === 'manual') {
			view.sort = ['manual'];
			view.reverse = false;
			return;
		}
		const rest = view.sort.filter((k) => k !== 'manual' && k !== key);
		view.sort = view.sort.includes(key) ? rest : [...rest, key];
		if (!view.sort.length) view.sort = ['manual'];
	}
	function moveSort(key: SortKey, dir: -1 | 1) {
		const i = view.sort.indexOf(key);
		const j = i + dir;
		if (i < 0 || j < 0 || j >= view.sort.length) return;
		const next = [...view.sort];
		[next[i], next[j]] = [next[j], next[i]];
		view.sort = next;
	}
	function setGroup(group: GroupKey) {
		view.group = group;
		popover = null;
	}
	function toggleFilter(field: FilterField, value: string) {
		const list = view.filter[field];
		view.filter[field] = list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
	}
	function toggleExclude(field: FilterField) {
		view.exclude = view.exclude.includes(field)
			? view.exclude.filter((f) => f !== field)
			: [...view.exclude, field];
	}
	function clearFilters() {
		view.filter = emptyFilter();
		view.exclude = [];
	}
	function reset() {
		view = defaultView();
		popover = null;
	}

	/** A global view may reference a tag/category/assignee this project doesn't have; drop those rather than filtering everything out. */
	function forThisProject(v: ViewState): ViewState {
		const categoryIds = new Set(categories.map((c) => c.id));
		const tagIds = new Set(tags.map((t) => t.id));
		const memberIds = new Set(members.map((m) => m.userId));
		return {
			...v,
			filter: {
				...v.filter,
				categories: v.filter.categories.filter((id) => id === '' || categoryIds.has(id)),
				tags: v.filter.tags.filter((id) => id === '' || tagIds.has(id)),
				assignees: v.filter.assignees.filter((id) => id === '' || memberIds.has(id))
			}
		};
	}
	function parseViewForProject(sv: SavedView): ViewState {
		return forThisProject(parseView(sv.config));
	}

	function applySavedView(sv: SavedView) {
		view = parseViewForProject(sv);
		popover = null;
	}

	let newViewName = $state('');
	let newViewGlobal = $state(false);
	let saving = $state(false);
	async function saveCurrentView() {
		const name = newViewName.trim();
		if (!name || !onSaveView) return;
		saving = true;
		try {
			await onSaveView(name, newViewGlobal);
			newViewName = '';
			newViewGlobal = false;
		} finally {
			saving = false;
		}
	}

	let togglingGlobalId = $state<string | null>(null);
	async function toggleGlobal(sv: SavedView) {
		if (!onSetGlobal) return;
		togglingGlobalId = sv.id;
		try {
			await onSetGlobal(sv.id, !sv.global);
		} finally {
			togglingGlobalId = null;
		}
	}

	let deletingId = $state<string | null>(null);
	async function removeView(sv: SavedView) {
		if (!onDeleteView || !confirm(`Delete the “${sv.name}” view?`)) return;
		deletingId = sv.id;
		try {
			await onDeleteView(sv.id);
		} finally {
			deletingId = null;
		}
	}

	let updatingId = $state<string | null>(null);
	async function updateView(sv: SavedView) {
		if (!onUpdateView) return;
		updatingId = sv.id;
		try {
			await onUpdateView(sv.id);
		} finally {
			updatingId = null;
		}
	}
</script>

<svelte:window onkeydown={(e) => e.key === 'Escape' && popover && (popover = null)} />

<div class="viewbar" role="toolbar" aria-label="Sort, group and filter tasks">
	{#if savedViews.length || onSaveView}
		{@const activeView = savedViews.find((sv) => viewsEqual(view, parseViewForProject(sv)))}
		<div class="pop-host">
			<button class="ctl" class:active={!!activeView} class:on={popover === 'views'} onclick={() => toggle('views')}>
				<Icon name="star" size={14} />
				Views{#if activeView}: <strong>{activeView.name}</strong>{/if}
			</button>
			{#if popover === 'views'}
				<button class="scrim" aria-label="Close" onclick={() => (popover = null)}></button>
				<div class="pop views">
					{#if savedViews.length}
						{#each savedViews as sv (sv.id)}
							{@const active = viewsEqual(view, parseViewForProject(sv))}
							<div class="pop-item saved-view">
								<button class="view-apply" class:active onclick={() => applySavedView(sv)}>
									<span class="truncate">{sv.name}</span>
								</button>
								{#if onSetGlobal}
									<button
										class="view-action"
										class:active={sv.global}
										title={sv.global ? 'Global — shows up on every project' : 'Make this view global'}
										disabled={togglingGlobalId === sv.id}
										onclick={() => toggleGlobal(sv)}
									>
										<Icon name="globe" size={13} />
									</button>
								{/if}
								{#if onUpdateView}
									<button
										class="view-action"
										title="Update view to current settings"
										disabled={updatingId === sv.id}
										onclick={() => updateView(sv)}
									>
										<Icon name="refresh-cw" size={13} />
									</button>
								{/if}
								{#if onDeleteView}
									<button
										class="view-delete"
										title="Delete view"
										disabled={deletingId === sv.id}
										onclick={() => removeView(sv)}
									>
										<Icon name="trash" size={13} />
									</button>
								{/if}
							</div>
						{/each}
					{:else}
						<div class="pop-empty">No saved views yet</div>
					{/if}
					{#if onSaveView}
						<hr />
						<form class="save-view" onsubmit={(e) => (e.preventDefault(), saveCurrentView())}>
							<input
								type="text"
								placeholder="Save current view as…"
								maxlength="80"
								bind:value={newViewName}
								disabled={saving}
							/>
							<button
								type="button"
								class="view-action"
								class:active={newViewGlobal}
								title={newViewGlobal ? 'Global — shows up on every project' : 'Make this view global'}
								disabled={saving}
								onclick={() => (newViewGlobal = !newViewGlobal)}
							>
								<Icon name="globe" size={14} />
							</button>
							<button type="submit" disabled={saving || !newViewName.trim()}>
								<Icon name="plus" size={14} />
							</button>
						</form>
					{/if}
				</div>
			{/if}
		</div>
	{/if}

	<div class="pop-host">
		<button class="ctl" class:active={!isManualSort(view.sort)} class:on={popover === 'sort'} onclick={() => toggle('sort')}>
			<Icon name="chevrons-up-down" size={14} />
			Sort{#if !isManualSort(view.sort)}: <strong>{sortSummary}{view.reverse ? ' ↑' : ''}</strong>{/if}
		</button>
		{#if popover === 'sort'}
			<button class="scrim" aria-label="Close" onclick={() => (popover = null)}></button>
			<div class="pop">
				<button class="pop-item" class:current={isManualSort(view.sort)} onclick={() => toggleSort('manual')}>
					<span class="tick">{#if isManualSort(view.sort)}<Icon name="check" size={13} strokeWidth={2.5} />{/if}</span>
					Manual
				</button>
				<hr />
				{#each Object.keys(SORT_LABELS).filter((k) => k !== 'manual') as SortKey[] as key (key)}
					{@const i = view.sort.indexOf(key)}
					<div class="pop-item sort-item" class:current={i >= 0}>
						<button class="sort-toggle" onclick={() => toggleSort(key)}>
							<span class="tick">{#if i >= 0}{i + 1}{/if}</span>
							{SORT_LABELS[key]}
						</button>
						{#if i >= 0}
							<button class="sort-move" title="Move up" disabled={i === 0} onclick={() => moveSort(key, -1)}>
								<Icon name="chevron-up" size={13} />
							</button>
							<button
								class="sort-move"
								title="Move down"
								disabled={i === view.sort.length - 1}
								onclick={() => moveSort(key, 1)}
							>
								<Icon name="chevron-down" size={13} />
							</button>
						{/if}
					</div>
				{/each}
				<hr />
				<label class="pop-item">
					<input type="checkbox" bind:checked={view.reverse} />
					Reverse order
				</label>
			</div>
		{/if}
	</div>

	<div class="pop-host">
		<button class="ctl" class:active={view.group !== 'none'} class:on={popover === 'group'} onclick={() => toggle('group')}>
			<Icon name="menu" size={14} />
			Group{#if view.group !== 'none'}: <strong>{GROUP_LABELS[view.group]}</strong>{/if}
		</button>
		{#if popover === 'group'}
			<button class="scrim" aria-label="Close" onclick={() => (popover = null)}></button>
			<div class="pop">
				{#each Object.keys(GROUP_LABELS) as GroupKey[] as key (key)}
					<button class="pop-item" class:current={view.group === key} onclick={() => setGroup(key)}>
						<span class="tick">{#if view.group === key}<Icon name="check" size={13} strokeWidth={2.5} />{/if}</span>
						{GROUP_LABELS[key]}
					</button>
				{/each}
			</div>
		{/if}
	</div>

	<div class="pop-host">
		<button class="ctl" class:active={activeFilters > 0} class:on={popover === 'filter'} onclick={() => toggle('filter')}>
			<Icon name="filter" size={14} />
			Filter{#if activeFilters}<span class="badge">{activeFilters}</span>{/if}
		</button>
		{#if popover === 'filter'}
			<button class="scrim" aria-label="Close" onclick={() => (popover = null)}></button>
			<div class="pop filter">
				{#each FIELDS as field (field)}
					<div class="section">
						<div class="section-head">
							{FILTER_LABELS[field]}
							<button
								class="mode"
								class:not={view.exclude.includes(field)}
								title={view.exclude.includes(field)
									? 'Showing tasks that match none of these; click to show tasks that match any'
									: 'Showing tasks that match any of these; click to show tasks that match none'}
								aria-pressed={view.exclude.includes(field)}
								onclick={() => toggleExclude(field)}
							>
								{view.exclude.includes(field) ? 'is not' : 'is'}
							</button>
							{#if view.filter[field].length}
								<button class="link" onclick={() => (view.filter[field] = [])}>Clear</button>
							{/if}
						</div>
						{#each options[field] as opt (opt.value)}
							{@const on = view.filter[field].includes(opt.value)}
							<button class="pop-item" onclick={() => toggleFilter(field, opt.value)} aria-pressed={on}>
								<span class="box" class:all={on}>
									{#if on}<Icon name="check" size={11} strokeWidth={3} />{/if}
								</span>
								{#if opt.color}<span class="swatch" style="--c: {opt.color}"></span>{/if}
								<span class="truncate" class:muted={!opt.value}>{opt.label}</span>
							</button>
						{/each}
					</div>
				{/each}
				{#if activeFilters}
					<hr />
					<button class="pop-item" onclick={clearFilters}>
						<Icon name="x" size={14} /> Clear all filters
					</button>
				{/if}
			</div>
		{/if}
	</div>

	{#each chips as chip (chip.field + ':' + chip.value)}
		<button
			class="chip"
			class:not={chip.not}
			title="Remove filter"
			onclick={() => toggleFilter(chip.field, chip.value)}
		>
			<span class="chip-field">{FILTER_LABELS[chip.field]}{chip.not ? ' is not' : ''}:</span>
			{chip.label}
			<Icon name="x" size={12} />
		</button>
	{/each}

	{#if customised}
		<button class="reset" onclick={reset}>Reset view</button>
	{/if}
</div>

<style>
	.viewbar {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: var(--space-1);
		margin-bottom: var(--space-3);
		font-size: var(--text-sm);
	}
	.ctl {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		height: 28px;
		padding: 0 var(--space-2);
		border-radius: var(--radius-sm);
		color: var(--text-subtle);
		font-weight: var(--weight-medium);
		transition: all var(--transition-fast);
	}
	.ctl:hover,
	.ctl.on {
		background: var(--surface-hover);
		color: var(--text);
	}
	.ctl.active {
		color: var(--accent-text);
	}
	.ctl strong {
		font-weight: var(--weight-semibold);
	}
	.badge {
		display: inline-grid;
		place-items: center;
		min-width: 17px;
		height: 17px;
		padding: 0 4px;
		border-radius: var(--radius-full);
		background: var(--accent);
		color: var(--accent-contrast);
		font-size: 11px;
	}
	.chip {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		height: 24px;
		padding: 0 var(--space-2);
		border-radius: var(--radius-full);
		background: var(--accent-soft);
		border: 1px solid var(--accent-border);
		color: var(--text);
		font-size: var(--text-xs);
	}
	.chip:hover {
		border-color: var(--accent);
	}
	.chip-field {
		color: var(--text-subtle);
	}
	.reset {
		height: 28px;
		padding: 0 var(--space-2);
		color: var(--text-subtle);
		border-radius: var(--radius-sm);
	}
	.reset:hover {
		color: var(--text);
		background: var(--surface-hover);
	}

	.pop-host {
		position: relative;
	}
	.scrim {
		position: fixed;
		inset: 0;
		z-index: var(--z-dropdown);
		cursor: default;
	}
	.pop {
		position: absolute;
		top: calc(100% + 4px);
		left: 0;
		z-index: calc(var(--z-dropdown) + 1);
		min-width: 190px;
		max-height: min(420px, 70vh);
		overflow-y: auto;
		display: flex;
		flex-direction: column;
		gap: 1px;
		background: var(--surface-raised);
		border: 1px solid var(--border);
		border-radius: var(--radius-md);
		box-shadow: var(--shadow-lg);
		padding: var(--space-1);
	}
	.pop.filter {
		min-width: 230px;
	}
	.pop.views {
		min-width: 220px;
	}
	.pop-empty {
		padding: var(--space-2) var(--space-3);
		color: var(--text-faint);
		font-size: var(--text-sm);
	}
	.saved-view {
		display: flex;
		align-items: center;
		gap: 0;
		padding: 0;
	}
	.view-apply {
		display: flex;
		align-items: center;
		flex: 1;
		min-width: 0;
		padding: 6px var(--space-1);
		border-radius: var(--radius-sm);
		font-size: var(--text-sm);
		color: var(--text);
		text-align: left;
		cursor: pointer;
	}
	.view-apply:hover {
		background: var(--surface-hover);
	}
	.view-apply.active {
		color: var(--accent-text);
		font-weight: var(--weight-medium);
	}
	.view-delete {
		display: grid;
		place-items: center;
		flex-shrink: 0;
		width: 17px;
		height: 17px;
		border-radius: var(--radius-sm);
		color: var(--text-faint);
	}
	.view-delete:hover {
		background: var(--surface-hover);
		color: var(--danger, #ef4444);
	}
	.view-action {
		display: grid;
		place-items: center;
		flex-shrink: 0;
		width: 17px;
		height: 17px;
		border-radius: var(--radius-sm);
		color: var(--text-faint);
	}
	.view-action:hover:not(:disabled) {
		background: var(--surface-hover);
		color: var(--text);
	}
	.view-action.active {
		color: var(--accent-text);
	}
	.save-view {
		display: flex;
		align-items: center;
		gap: var(--space-1);
		padding: var(--space-1) var(--space-2);
	}
	.save-view input {
		flex: 1;
		min-width: 0;
		height: 26px;
		padding: 0 var(--space-2);
		border: 1px solid var(--border);
		border-radius: var(--radius-sm);
		background: var(--surface);
		color: var(--text);
		font-size: var(--text-sm);
	}
	.save-view button[type='submit'] {
		display: grid;
		place-items: center;
		width: 26px;
		height: 26px;
		flex-shrink: 0;
		border-radius: var(--radius-sm);
		color: var(--accent-text);
	}
	.save-view button[type='submit']:hover:not(:disabled) {
		background: var(--surface-hover);
	}
	.save-view button[type='submit']:disabled {
		color: var(--text-faint);
		cursor: default;
	}
	.pop hr {
		margin: var(--space-1) 0;
		border-color: var(--border-subtle);
	}
	.section + .section {
		margin-top: var(--space-1);
		padding-top: var(--space-1);
		border-top: 1px solid var(--border-subtle);
	}
	.section-head {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-1) var(--space-3);
		color: var(--text-faint);
		font-size: 11px;
		font-weight: var(--weight-medium);
		text-transform: uppercase;
		letter-spacing: 0.04em;
	}
	.link {
		margin-left: auto;
		color: var(--accent-text);
		text-transform: none;
		letter-spacing: 0;
	}
	/* "is" / "is not": flips the field to show tasks matching none of its values. */
	.mode {
		padding: 0 6px;
		border-radius: var(--radius-full);
		border: 1px solid var(--border-subtle);
		color: var(--text-faint);
		font-size: 10px;
		text-transform: none;
		letter-spacing: 0;
		line-height: 16px;
	}
	.mode:hover {
		color: var(--text);
		background: var(--surface-hover);
	}
	.mode.not {
		border-color: var(--danger);
		color: var(--danger);
	}
	.chip.not .chip-field {
		color: var(--danger);
	}
	.pop-item {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		width: 100%;
		padding: 6px var(--space-3);
		border-radius: var(--radius-sm);
		font-size: var(--text-sm);
		color: var(--text);
		text-align: left;
		cursor: pointer;
	}
	.pop-item:hover {
		background: var(--surface-hover);
	}
	.pop-item.current {
		font-weight: var(--weight-medium);
	}
	.sort-item {
		padding: 0;
		cursor: default;
	}
	.sort-item:hover {
		background: none;
	}
	.sort-toggle {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		flex: 1;
		min-width: 0;
		padding: 6px var(--space-3);
		border-radius: var(--radius-sm);
		text-align: left;
		cursor: pointer;
	}
	.sort-toggle:hover {
		background: var(--surface-hover);
	}
	.sort-move {
		display: grid;
		place-items: center;
		width: 22px;
		height: 22px;
		flex-shrink: 0;
		margin-right: 2px;
		border-radius: var(--radius-sm);
		color: var(--text-faint);
	}
	.sort-move:hover:not(:disabled) {
		background: var(--surface-hover);
		color: var(--text);
	}
	.sort-move:disabled {
		opacity: 0.3;
		cursor: default;
	}
	.tick {
		display: inline-flex;
		width: 13px;
		color: var(--accent-text);
	}
	.muted {
		color: var(--text-subtle);
	}
	.box {
		display: grid;
		place-items: center;
		width: 15px;
		height: 15px;
		flex-shrink: 0;
		border: 1.5px solid var(--border-strong);
		border-radius: 4px;
		color: var(--accent-contrast);
	}
	.box.all {
		background: var(--accent);
		border-color: var(--accent);
	}
	.swatch {
		width: 8px;
		height: 8px;
		flex-shrink: 0;
		border-radius: var(--radius-full);
		background: var(--c);
	}
</style>
