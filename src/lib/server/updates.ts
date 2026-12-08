import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { db } from './db';
import { attachments, todoUpdates, todos } from './db/app.schema';
import { user } from './db/auth.schema';
import { newId } from './ids';
import { recordEvents } from './history';
import { isAiRequest } from './request-context';
import type { StoredUpload } from './uploads';
import type { TodoUpdate } from '#lib/types';

// Same cap as task notes: TEXT holds ~16k utf8mb4 chars at worst.
export const MAX_UPDATE_LEN = 15000;

const rawUrl = (projectId: string, attachmentId: string) =>
	`/api/projects/${projectId}/attachments/${attachmentId}/raw`;

/** A task's updates, oldest first, each with its attached files. */
export async function listUpdates(projectId: string, todoId: string): Promise<TodoUpdate[]> {
	const rows = await db
		.select({
			id: todoUpdates.id,
			body: todoUpdates.body,
			source: todoUpdates.source,
			createdAt: todoUpdates.createdAt,
			updatedAt: todoUpdates.updatedAt,
			authorId: user.id,
			authorName: user.name,
			authorEmail: user.email,
			authorImage: user.image
		})
		.from(todoUpdates)
		.innerJoin(todos, eq(todos.id, todoUpdates.todoId))
		.leftJoin(user, eq(user.id, todoUpdates.authorId))
		.where(and(eq(todoUpdates.todoId, todoId), eq(todos.projectId, projectId), isNull(todos.deletedAt)))
		.orderBy(asc(todoUpdates.createdAt));
	if (!rows.length) return [];

	const files = await db
		.select({
			id: attachments.id,
			updateId: attachments.updateId,
			name: attachments.name,
			mime: attachments.mime,
			size: attachments.size
		})
		.from(attachments)
		.where(inArray(attachments.updateId, rows.map((r) => r.id)))
		.orderBy(asc(attachments.createdAt));

	return rows.map((r) => ({
		id: r.id,
		body: r.body,
		source: r.source,
		createdAt: r.createdAt,
		updatedAt: r.updatedAt,
		author: r.authorId
			? { id: r.authorId, name: r.authorName!, email: r.authorEmail!, image: r.authorImage }
			: null,
		attachments: files
			.filter((f) => f.updateId === r.id)
			.map((f) => ({ id: f.id, name: f.name, mime: f.mime, size: f.size, url: rawUrl(projectId, f.id) }))
	}));
}

/** Post an update with already-stored files. Bumps the task's updatedAt so open views refresh. */
export async function createUpdate(
	todoId: string,
	authorId: string,
	body: string | null,
	files: StoredUpload[]
): Promise<string> {
	const id = newId();
	await db.transaction(async (tx) => {
		await tx.insert(todoUpdates).values({
			id,
			todoId,
			authorId,
			body: body?.trim().slice(0, MAX_UPDATE_LEN) || null,
			source: isAiRequest() ? 'ai' : 'user'
		});
		if (files.length) {
			await tx.insert(attachments).values(
				files.map((f) => ({ id: f.id, todoId, updateId: id, key: f.key, name: f.name, mime: f.mime, size: f.size }))
			);
		}
		await tx.update(todos).set({ updatedAt: new Date() }).where(eq(todos.id, todoId));
		await recordEvents(tx, authorId, [{ todoId, field: 'update', to: excerpt(body, files.length) }]);
	});
	return id;
}

/** A short history line for an update: its first words, or the file count. */
function excerpt(body: string | null, files: number): string {
	const text = (body ?? '').replace(/\s+/g, ' ').trim();
	if (text) return text.length > 80 ? `${text.slice(0, 79)}…` : text;
	return `${files} file${files === 1 ? '' : 's'}`;
}

/** Fetch an update, verifying it's on a live task in the project. */
export async function getUpdate(projectId: string, updateId: string) {
	const [row] = await db
		.select({ id: todoUpdates.id, todoId: todoUpdates.todoId, authorId: todoUpdates.authorId })
		.from(todoUpdates)
		.innerJoin(todos, eq(todos.id, todoUpdates.todoId))
		.where(and(eq(todoUpdates.id, updateId), eq(todos.projectId, projectId), isNull(todos.deletedAt)))
		.limit(1);
	return row ?? null;
}

export async function editUpdate(update: { id: string; todoId: string }, body: string) {
	await db
		.update(todoUpdates)
		.set({ body: body.trim().slice(0, MAX_UPDATE_LEN) || null })
		.where(eq(todoUpdates.id, update.id));
	await db.update(todos).set({ updatedAt: new Date() }).where(eq(todos.id, update.todoId));
}

/** Delete an update and its file rows; returns the storage keys to remove. */
export async function deleteUpdate(update: { id: string; todoId: string }): Promise<string[]> {
	return db.transaction(async (tx) => {
		const keys = (
			await tx.select({ key: attachments.key }).from(attachments).where(eq(attachments.updateId, update.id))
		).map((r) => r.key);
		await tx.delete(todoUpdates).where(eq(todoUpdates.id, update.id));
		await tx.update(todos).set({ updatedAt: new Date() }).where(eq(todos.id, update.todoId));
		return keys;
	});
}
