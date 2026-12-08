import { sql } from 'drizzle-orm';
import { todos, todoDependencies } from './db/app.schema';

/**
 * SQL conditions on a row of `todos`, for counts that treat a task waiting on
 * another open task (in any project) the same as one on hold.
 */
export function waitingSql() {
	return sql`exists (select 1 from ${todoDependencies} dep_w inner join ${todos} dep_t on dep_t.id = dep_w.depends_on_id where dep_w.todo_id = ${todos.id} and dep_t.completed = false and dep_t.deleted_at is null)`;
}

/** Open and either on hold or waiting on another open task. */
export function heldSql() {
	return sql`(${todos.completed} = false and (${todos.onHoldAt} is not null or ${waitingSql()}))`;
}
