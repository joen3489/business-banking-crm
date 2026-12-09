import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const VERSION_PREFIX = 'v1:';

/** The additional authenticated data: a sealed token opens only for its own user and connection. */
export function mailAad(userId: string, connectionId: string): string {
  return `${userId}:${connectionId}`;
}

/**
 * Reads CRM_MAIL_KEY: base64 of exactly 32 bytes. Absent gives null, unless `required`, which
 * production entra mode sets. A malformed key always throws.
 */
export function loadMailKey(
  env: Record<string, string | undefined>,
  required: boolean,
): Buffer | null {
  const raw = env.CRM_MAIL_KEY?.trim();
  if (!raw) {
    if (required) {
      throw new Error('CRM_MAIL_KEY is required: base64 of 32 random bytes');
    }
    return null;
  }
  const key = Buffer.from(raw, 'base64');
  const canonical = raw.replace(/=+$/, '');
  if (key.length !== KEY_BYTES || key.toString('base64').replace(/=+$/, '') !== canonical) {
    throw new Error('CRM_MAIL_KEY must be base64 of exactly 32 bytes');
  }
  return key;
}

/** `v1:` + base64(iv | ciphertext | tag), AES-256-GCM. */
export function sealSecret(plain: string, key: Buffer, aad: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aad));
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return VERSION_PREFIX + Buffer.concat([iv, body, cipher.getAuthTag()]).toString('base64');
}

/** Throws when the key, the additional data or the sealed text is wrong. */
export function openSecret(sealed: string, key: Buffer, aad: string): string {
  if (!sealed.startsWith(VERSION_PREFIX)) {
    throw new Error('Unknown seal version');
  }
  const packed = Buffer.from(sealed.slice(VERSION_PREFIX.length), 'base64');
  if (packed.length <= IV_BYTES + TAG_BYTES) {
    throw new Error('Sealed value is malformed');
  }
  const decipher = createDecipheriv('aes-256-gcm', key, packed.subarray(0, IV_BYTES));
  decipher.setAAD(Buffer.from(aad));
  decipher.setAuthTag(packed.subarray(packed.length - TAG_BYTES));
  const body = packed.subarray(IV_BYTES, packed.length - TAG_BYTES);
  return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
}
