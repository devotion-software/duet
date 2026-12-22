import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

// AES-256-GCM with keys derived from SECRETS_KEY (falling back to the auth secret).
// Changing whichever is in use makes existing values unreadable, so set SECRETS_KEY
// in production and keep it stable. Each purpose gets its own derived key.
export type KeyPurpose = 'project-secrets:v1' | 'sentry-connections:v1';

const keys = new Map<KeyPurpose, Buffer>();
function encryptionKey(purpose: KeyPurpose): Buffer {
	let key = keys.get(purpose);
	if (!key) {
		const material = process.env.SECRETS_KEY || process.env.BETTER_AUTH_SECRET;
		if (!material) throw new Error('SECRETS_KEY (or BETTER_AUTH_SECRET) must be set to store secrets');
		key = Buffer.from(hkdfSync('sha256', material, 'duet', purpose, 32));
		keys.set(purpose, key);
	}
	return key;
}

/**
 * Encrypts to "iv.tag.ciphertext", each base64url. `context` (the owner and row ids) is bound
 * in as associated data, so a ciphertext copied into another row fails to decrypt rather
 * than leaking.
 */
export function encrypt(plain: string, purpose: KeyPurpose, context: string): string {
	const iv = randomBytes(12);
	const cipher = createCipheriv('aes-256-gcm', encryptionKey(purpose), iv);
	cipher.setAAD(Buffer.from(context));
	const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
	return [iv, cipher.getAuthTag(), data].map((b) => b.toString('base64url')).join('.');
}

export function decrypt(stored: string, purpose: KeyPurpose, context: string): string {
	const [iv, tag, data] = stored.split('.').map((p) => Buffer.from(p, 'base64url'));
	const decipher = createDecipheriv('aes-256-gcm', encryptionKey(purpose), iv);
	decipher.setAAD(Buffer.from(context));
	decipher.setAuthTag(tag);
	return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}
