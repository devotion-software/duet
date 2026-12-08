import { and, eq, isNull, ne } from 'drizzle-orm';
import { alias } from 'drizzle-orm/mysql-core';
import { db } from './db';
import { todos, todoDependencies } from './db/app.schema';
import { listTodos } from './todos';
import { deliver, hasListeners } from './realtime';

/**
 * Re-send, to their own projects, the tasks elsewhere that wait on a task in
 * `projectId`, so their waiting state and the dependency's title and status keep up.
 */
export async function refreshDependentsOf(projectId: string): Promise<void> {
	const dependsOn = alias(todos, 'depends_on');
	const rows = await db
		.selectDistinct({ id: todos.id, projectId: todos.projectId })
		.from(todoDependencies)
		.innerJoin(todos, eq(todos.id, todoDependencies.todoId))
		.innerJoin(dependsOn, eq(dependsOn.id, todoDependencies.dependsOnId))
		.where(and(eq(dependsOn.projectId, projectId), ne(todos.projectId, projectId), isNull(todos.deletedAt)));

	const byProject = new Map<string, Set<string>>();
	for (const r of rows) {
		if (!hasListeners(r.projectId)) continue;
		byProject.set(r.projectId, (byProject.get(r.projectId) ?? new Set()).add(r.id));
	}
	for (const [pid, ids] of byProject) {
		const payload = (await listTodos(pid)).filter((t) => ids.has(t.id));
		if (payload.length) deliver(pid, { type: 'todos.updated', payload });
	}
}
