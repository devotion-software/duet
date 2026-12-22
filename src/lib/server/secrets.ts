import { and, asc, desc, eq } from 'drizzle-orm';
import { db } from './db';
import { projectSecrets } from './db/app.schema';
import { decrypt as decryptValue, encrypt as encryptValue } from './encryption';
import { newId } from './ids';

export interface SecretSummary {
	id: string;
	name: string;
	note: string | null;
	createdAt: Date;
	updatedAt: Date;
}

// ─── Encryption ─────────────────────────────────────────────────────────────
// Bound to the project + secret ids; see server/encryption.ts.
const encrypt = (plain: string, projectId: string, secretId: string) =>
	encryptValue(plain, 'project-secrets:v1', `${projectId}:${secretId}`);
const decrypt = (stored: string, projectId: string, secretId: string) =>
	decryptValue(stored, 'project-secrets:v1', `${projectId}:${secretId}`);

// ─── Queries ────────────────────────────────────────────────────────────────
const summaryColumns = {
	id: projectSecrets.id,
	name: projectSecrets.name,
	note: projectSecrets.note,
	createdAt: projectSecrets.createdAt,
	updatedAt: projectSecrets.updatedAt
};

/** Names and notes only; values are never included in listings. */
export async function listSecrets(projectId: string): Promise<SecretSummary[]> {
	return db
		.select(summaryColumns)
		.from(projectSecrets)
		.where(eq(projectSecrets.projectId, projectId))
		.orderBy(asc(projectSecrets.name));
}

/** Decrypted value of one secret, or null if it doesn't exist in this project. */
export async function revealSecret(projectId: string, secretId: string): Promise<string | null> {
	const [row] = await db
		.select({ value: projectSecrets.value })
		.from(projectSecrets)
		.where(and(eq(projectSecrets.projectId, projectId), eq(projectSecrets.id, secretId)));
	return row ? decrypt(row.value, projectId, secretId) : null;
}

export interface SecretInput {
	name: string;
	value: string;
	note?: string | null;
}

export async function createSecret(
	projectId: string,
	userId: string,
	input: SecretInput
): Promise<SecretSummary> {
	const id = newId();
	await db.insert(projectSecrets).values({
		id,
		projectId,
		name: input.name,
		note: input.note || null,
		value: encrypt(input.value, projectId, id),
		createdById: userId
	});
	const [row] = await db.select(summaryColumns).from(projectSecrets).where(eq(projectSecrets.id, id));
	return row;
}

/** Updates the given fields; omit `value` to keep the stored secret unchanged. */
export async function updateSecret(
	projectId: string,
	secretId: string,
	patch: Partial<SecretInput>
): Promise<SecretSummary | null> {
	const values: Record<string, unknown> = {};
	if (patch.name !== undefined) values.name = patch.name;
	if (patch.note !== undefined) values.note = patch.note || null;
	if (patch.value !== undefined) values.value = encrypt(patch.value, projectId, secretId);
	const where = and(eq(projectSecrets.projectId, projectId), eq(projectSecrets.id, secretId));
	if (Object.keys(values).length) await db.update(projectSecrets).set(values).where(where);
	const [row] = await db.select(summaryColumns).from(projectSecrets).where(where);
	return row ?? null;
}

export async function deleteSecret(projectId: string, secretId: string) {
	await db
		.delete(projectSecrets)
		.where(and(eq(projectSecrets.projectId, projectId), eq(projectSecrets.id, secretId)));
}

/** Decrypted value of the project's secret with this name (the newest, if several share it), or null. */
export async function getSecretByName(projectId: string, name: string): Promise<string | null> {
	const [row] = await db
		.select({ id: projectSecrets.id, value: projectSecrets.value })
		.from(projectSecrets)
		.where(and(eq(projectSecrets.projectId, projectId), eq(projectSecrets.name, name)))
		.orderBy(desc(projectSecrets.updatedAt))
		.limit(1);
	return row ? decrypt(row.value, projectId, row.id) : null;
}
