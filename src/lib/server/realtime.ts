/**
 * In-process pub/sub for live updates. Each project is a channel; SSE
 * connections subscribe and mutation endpoints publish. Single-node only
 * (swap for Redis pub/sub to scale horizontally).
 */

export interface RealtimeEvent {
	type:
		| 'todo.created'
		| 'todo.updated'
		| 'todo.deleted'
		| 'todos.updated'
		| 'todos.deleted'
		| 'todos.imported'
		| 'todos.reordered'
		| 'tag.changed'
		| 'category.changed'
		| 'member.changed'
		| 'project.updated';
	/** Client id of the actor, so the originating tab can ignore its own echo. */
	origin?: string;
	payload?: unknown;
}

type Listener = (event: RealtimeEvent) => void;

const channels = new Map<string, Set<Listener>>();

export function subscribe(projectId: string, listener: Listener): () => void {
	let set = channels.get(projectId);
	if (!set) {
		set = new Set();
		channels.set(projectId, set);
	}
	set.add(listener);
	return () => {
		set!.delete(listener);
		if (set!.size === 0) channels.delete(projectId);
	};
}

export function publish(projectId: string, event: RealtimeEvent): void {
	deliver(projectId, event);
	if (CHANGES_TASKS.has(event.type)) scheduleDependentsRefresh(projectId);
}

/** Send an event to a project's listeners only, without the follow-up below. */
export function deliver(projectId: string, event: RealtimeEvent): void {
	const set = channels.get(projectId);
	if (!set) return;
	for (const listener of set) {
		try {
			listener(event);
		} catch {
			// A broken listener shouldn't break the others.
		}
	}
}

export function hasListeners(projectId: string): boolean {
	return !!channels.get(projectId)?.size;
}

// Tasks in other projects can wait on this project's tasks, and their "Waiting" state
// follows these. After a change here, re-send those tasks to their own projects;
// a burst of changes to one project is coalesced into a single refresh.
const CHANGES_TASKS = new Set<RealtimeEvent['type']>(['todo.updated', 'todos.updated', 'todo.deleted', 'todos.deleted']);
const pendingRefresh = new Set<string>();
function scheduleDependentsRefresh(projectId: string) {
	if (pendingRefresh.has(projectId)) return;
	pendingRefresh.add(projectId);
	setTimeout(() => {
		pendingRefresh.delete(projectId);
		import('./dependents')
			.then((m) => m.refreshDependentsOf(projectId))
			.catch((e) => console.error('Refreshing dependent tasks failed', e));
	}, 50);
}
