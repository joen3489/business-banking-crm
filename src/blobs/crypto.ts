import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export const ENCRYPTED_CATEGORIES = ['tax', 'banking', 'subscription'] as const;

export function isEncryptedCategory(category: string): boolean {
  return (ENCRYPTED_CATEGORIES as readonly string[]).includes(category);
}

export type MasterKey = {
  keyId: string;
  key: Buffer;
  /** Keys that may open existing rows during a rotation (previous and next); new uploads never use them. */
  readKeys?: MasterKey[];
};

export type SealedFields = {
  keyId: string;
  /** base64 of the wrapping IV, the wrapped data key and the wrapping tag. */
  wrappedKey: string;
  iv: string;
  authTag: string;
};

const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;

function parseKey(raw: string | undefined, name: string): Buffer | null {
  const value = raw?.trim();
  if (!value) {
    return null;
  }
  if (!/^[0-9a-fA-F]{64}$/.test(value)) {
    throw new Error(`${name} must be 64 hex characters`);
  }
  return Buffer.from(value, 'hex');
}

type Env = Record<string, string | undefined>;

/** An optional key from `<prefix>` and `<prefix>_ID` (the ID is required alongside a key). */
function loadNamedKey(env: Env, prefix: string, defaultId?: string): MasterKey | null {
  const key = parseKey(env[prefix], prefix);
  if (!key) {
    return null;
  }
  const keyId = env[`${prefix}_ID`]?.trim() || defaultId;
  if (!keyId) {
    throw new Error(`${prefix}_ID is required with ${prefix}`);
  }
  return { keyId, key, readKeys: [] };
}

/**
 * Reads CRM_DOC_MASTER_KEY (64 hex characters) with CRM_DOC_MASTER_KEY_ID, plus the read-only
 * CRM_DOC_MASTER_KEY_PREVIOUS and CRM_DOC_MASTER_KEY_NEXT used while rotating. Absent gives null;
 * malformed throws.
 */
export function loadMasterKey(env: Env): MasterKey | null {
  const current = loadNamedKey(env, 'CRM_DOC_MASTER_KEY', 'k1');
  if (!current) {
    return null;
  }
  const readKeys = ['CRM_DOC_MASTER_KEY_PREVIOUS', 'CRM_DOC_MASTER_KEY_NEXT'].flatMap((prefix) => {
    const extra = loadNamedKey(env, prefix);
    return extra ? [extra] : [];
  });
  const loaded = [current, ...readKeys];
  const ids = new Set(loaded.map((entry) => entry.keyId));
  if (ids.size !== loaded.length) {
    throw new Error('Master key ids must be different from one another');
  }
  const bytes = new Set(loaded.map((entry) => entry.key.toString('hex')));
  if (bytes.size !== loaded.length) {
    throw new Error('Master keys must be different from one another');
  }
  return { ...current, readKeys };
}

/** The key that can open rows wrapped under `keyId`, if one is loaded. */
export function keyFor(master: MasterKey, keyId: string): MasterKey | undefined {
  return [master, ...(master.readKeys ?? [])].find((candidate) => candidate.keyId === keyId);
}

function wrapDataKey(dataKey: Buffer, master: MasterKey, context: string): string {
  const wrapIv = randomBytes(IV_BYTES);
  const wrapper = createCipheriv('aes-256-gcm', master.key, wrapIv);
  wrapper.setAAD(Buffer.from(context));
  const wrapped = Buffer.concat([wrapper.update(dataKey), wrapper.final()]);
  return Buffer.concat([wrapIv, wrapped, wrapper.getAuthTag()]).toString('base64');
}

/** `context` (the version ID) is authenticated with the ciphertext and the wrapped key. */
export function sealBytes(
  plain: Uint8Array,
  master: MasterKey,
  context: string,
): { ciphertext: Buffer; fields: SealedFields } {
  const dataKey = randomBytes(KEY_BYTES);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', dataKey, iv);
  cipher.setAAD(Buffer.from(context));
  const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()]);
  const fields = {
    keyId: master.keyId,
    wrappedKey: wrapDataKey(dataKey, master, context),
    iv: iv.toString('hex'),
    authTag: cipher.getAuthTag().toString('hex'),
  };
  return { ciphertext, fields };
}

function unwrapDataKey(fields: SealedFields, master: MasterKey, context: string): Buffer {
  const packed = Buffer.from(fields.wrappedKey, 'base64');
  if (packed.length !== IV_BYTES + KEY_BYTES + TAG_BYTES) {
    throw new Error('Wrapped key is malformed');
  }
  const unwrapper = createDecipheriv('aes-256-gcm', master.key, packed.subarray(0, IV_BYTES));
  unwrapper.setAAD(Buffer.from(context));
  unwrapper.setAuthTag(packed.subarray(packed.length - TAG_BYTES));
  return Buffer.concat([
    unwrapper.update(packed.subarray(IV_BYTES, packed.length - TAG_BYTES)),
    unwrapper.final(),
  ]);
}

/** Throws when the key ID is unknown or the wrapped key or ciphertext was altered. */
export function openBytes(
  ciphertext: Uint8Array,
  fields: SealedFields,
  master: MasterKey,
  context: string,
): Buffer {
  const opener = keyFor(master, fields.keyId);
  if (!opener) {
    throw new Error(`No master key is loaded for key id ${fields.keyId}`);
  }
  if (fields.iv.length !== IV_BYTES * 2 || fields.authTag.length !== TAG_BYTES * 2) {
    throw new Error('IV or authentication tag has the wrong length');
  }
  const dataKey = unwrapDataKey(fields, opener, context);
  const decipher = createDecipheriv('aes-256-gcm', dataKey, Buffer.from(fields.iv, 'hex'));
  decipher.setAAD(Buffer.from(context));
  decipher.setAuthTag(Buffer.from(fields.authTag, 'hex'));
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

/** Moves a wrapped data key from one master key to another without touching the object. Throws if `from` is wrong. */
export function rewrapKey(
  fields: Pick<SealedFields, 'keyId' | 'wrappedKey'>,
  from: MasterKey,
  to: MasterKey,
  context: string,
): { keyId: string; wrappedKey: string } {
  const dataKey = unwrapDataKey({ ...fields, iv: '', authTag: '' }, from, context);
  return { keyId: to.keyId, wrappedKey: wrapDataKey(dataKey, to, context) };
}

/** True when the wrapped key opens under `master`; used to verify a rotation. */
export function canUnwrap(wrappedKey: string, master: MasterKey, context: string): boolean {
  try {
    unwrapDataKey({ keyId: master.keyId, wrappedKey, iv: '', authTag: '' }, master, context);
    return true;
  } catch {
    return false;
  }
}
