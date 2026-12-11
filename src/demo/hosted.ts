/** Settings for a hosted demo (for example on Railway): a fresh fictional database at each start, and an access code. */
import { createHash, timingSafeEqual } from 'node:crypto';

const MIN_CODE_LENGTH = 8;

let accessCodeHash: Buffer | null = null;

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest();

/** `CRM_DEMO_REBUILD=1`: rebuild the demo database from the seed at every start. */
export function demoRebuildOn(env: NodeJS.ProcessEnv): boolean {
  return env.CRM_DEMO_REBUILD === '1';
}

/**
 * `CRM_DEMO_ACCESS_CODE`: when set, the demo sign-in asks for this code before a sample user is
 * picked. Shorter than 8 characters stops the server at startup. Only its hash is kept in memory.
 */
export function useDemoAccessCode(code: string | undefined): void {
  const trimmed = code?.trim() ?? '';
  if (trimmed === '') {
    accessCodeHash = null;
    return;
  }
  if (trimmed.length < MIN_CODE_LENGTH) {
    throw new Error(`CRM_DEMO_ACCESS_CODE must be at least ${MIN_CODE_LENGTH} characters.`);
  }
  accessCodeHash = sha256(trimmed);
}

export function demoAccessCodeRequired(): boolean {
  return accessCodeHash !== null;
}

/** Whether the typed code opens the demo; always true when no code is set. */
export function demoAccessCodeMatches(typed: string | null): boolean {
  if (!accessCodeHash) {
    return true;
  }
  return timingSafeEqual(sha256((typed ?? '').trim()), accessCodeHash);
}
