import { createPublicKey } from 'node:crypto';
import type { KeyObject } from 'node:crypto';

/** The HTTP client used for Microsoft; tests pass a fake. */
export type Fetcher = typeof fetch;

const KEY_LIFETIME_MS = 24 * 3600 * 1000;
/** An unknown `kid` forces a refetch, and no more than one every five minutes. */
const FORCED_REFETCH_GAP_MS = 5 * 60 * 1000;

export function keysUrl(tenantId: string): string {
  return `https://login.microsoftonline.com/${tenantId}/discovery/v2.0/keys`;
}

export type KeyCache = { find: (kid: string) => Promise<KeyObject | undefined> };

type Jwk = { kid?: unknown; kty?: unknown };

function importKeys(body: unknown): Map<string, KeyObject> {
  const list = (body as { keys?: unknown } | null)?.keys;
  const keys = new Map<string, KeyObject>();
  for (const jwk of Array.isArray(list) ? (list as Jwk[]) : []) {
    if (jwk.kty !== 'RSA' || typeof jwk.kid !== 'string') {
      continue;
    }
    try {
      keys.set(jwk.kid, createPublicKey({ key: jwk as object, format: 'jwk' }));
    } catch {
      continue;
    }
  }
  return keys;
}

/** The tenant's signing keys, kept for a day and refetched once when a token names an unknown key. */
export function createKeyCache(
  tenantId: string,
  fetcher: Fetcher,
  now: () => number = Date.now,
): KeyCache {
  let keys = new Map<string, KeyObject>();
  let fetchedAt = Number.NEGATIVE_INFINITY;
  let forcedAt = Number.NEGATIVE_INFINITY;
  async function refresh(): Promise<void> {
    const response = await fetcher(keysUrl(tenantId));
    if (!response.ok) {
      throw new Error(`Signing key fetch failed with status ${response.status}`);
    }
    keys = importKeys(await response.json());
    fetchedAt = now();
  }
  return {
    find: async (kid) => {
      if (now() - fetchedAt > KEY_LIFETIME_MS) {
        await refresh();
      }
      if (!keys.has(kid) && now() - forcedAt > FORCED_REFETCH_GAP_MS) {
        forcedAt = now();
        await refresh();
      }
      return keys.get(kid);
    },
  };
}
