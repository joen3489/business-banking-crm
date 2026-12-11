import { createHmac } from 'node:crypto';

/** Tax IDs and account numbers are kept only as a keyed hash and their last four characters. */
export type SensitiveKind = 'tax_id' | 'account_number';
export type Fingerprint = { value: string; last4: string };

/** Fixed for demo and tests, so a restarted demo still matches its own data. Never used in production. */
const DEV_SECRET = 'crm-dev-fingerprint-secret-not-for-production';
const MIN_SECRET_LENGTH = 32;

let secret: string | null = null;

/** What the server knows when it decides whether a real secret is needed. */
export type SecretNeed = { mode: string; remoteOrigin: boolean; tableauOn: boolean };

/**
 * Whether `CRM_FINGERPRINT_SECRET` must be set: in production, with Entra sign-in, behind a
 * public (not localhost) address, or with a real Tableau server. Demo mode holds fictional data
 * and keeps the fixed development secret.
 */
export function fingerprintSecretRequired(
  env: Record<string, string | undefined>,
  need: SecretNeed,
): boolean {
  if (need.mode === 'demo') {
    return false;
  }
  return (
    env.NODE_ENV === 'production' || need.mode === 'entra' || need.remoteOrigin || need.tableauOn
  );
}

/**
 * The secret for hashing keys: `CRM_FINGERPRINT_SECRET`. When it is `required` it must be set; a
 * value that is set but too short is refused either way. Only an unset secret, not required,
 * falls back to the fixed development secret.
 */
export function loadFingerprintSecret(
  env: Record<string, string | undefined>,
  required: boolean,
): string {
  const given = env.CRM_FINGERPRINT_SECRET?.trim() ?? '';
  if (given.length >= MIN_SECRET_LENGTH) {
    return given;
  }
  if (given !== '' || required) {
    throw new Error(`CRM_FINGERPRINT_SECRET must be set, at least ${MIN_SECRET_LENGTH} characters`);
  }
  return DEV_SECRET;
}

/** Sets the secret every fingerprint uses. The server calls it once at start; nothing else may hash a key before. */
export function useFingerprintSecret(value: string): void {
  secret = value;
}

/** A 9-digit tax ID without hyphens, or an account number without spaces or hyphens; null when it cannot be one. */
export function normalizeSensitiveKey(kind: SensitiveKind, raw: string): string | null {
  if (kind === 'tax_id') {
    const digits = raw.replace(/[\s-]/g, '');
    return /^\d{9}$/.test(digits) ? digits : null;
  }
  const compact = raw.replace(/[\s-]/g, '').toUpperCase();
  return /^[A-Z0-9]{4,34}$/.test(compact) ? compact : null;
}

/** The keyed hash and last four of a key. The raw number goes no further than this function. */
export function fingerprintOf(kind: SensitiveKind, raw: string): Fingerprint | null {
  const normalized = normalizeSensitiveKey(kind, raw);
  if (normalized === null) {
    return null;
  }
  if (secret === null) {
    throw new Error('The fingerprint secret has not been set');
  }
  const value = createHmac('sha256', secret).update(`${kind}:${normalized}`).digest('hex');
  return { value, last4: normalized.slice(-4) };
}

/** What a page may show of a sensitive key. */
export function maskedKey(last4: string): string {
  return `•••• ${last4}`;
}
