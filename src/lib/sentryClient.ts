import { toasts } from '#lib/components/ui/toast.svelte';
import type { SentryIssueTask } from '#lib/sentryIssues';

/** JSON request to one of Duet's Sentry endpoints; throws with the server's message. */
export async function sentryFetch<T>(url: string, init: RequestInit = {}): Promise<T> {
	const res = await fetch(url, {
		...init,
		headers: { 'content-type': 'application/json', ...init.headers }
	});
	const body = await res.json().catch(() => null);
	if (!res.ok) throw new Error(body?.message ?? 'Something went wrong');
	return body as T;
}

interface CreatedTask {
	task: SentryIssueTask;
	created: boolean;
	linkedBack: boolean | null;
	/** The full task, when it's new. */
	todo?: Record<string, unknown>;
}

/** Create a task from an issue (or get its existing one), saying how it went. */
export async function createSentryTask(
	projectId: string,
	linkId: string,
	issueId: string,
	clientId?: string
): Promise<CreatedTask> {
	const result = await sentryFetch<CreatedTask>(`/api/projects/${projectId}/sentry/tasks`, {
		method: 'POST',
		headers: clientId ? { 'x-client-id': clientId } : undefined,
		body: JSON.stringify({ linkId, issueId })
	});
	if (!result.created) toasts.info('This issue already has a task');
	else if (result.linkedBack === false)
		toasts.warning('Task created, but it couldn’t be added to the Sentry issue');
	else toasts.success('Task created');
	return result;
}
