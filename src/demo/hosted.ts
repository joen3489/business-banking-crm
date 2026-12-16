/** Settings for a hosted demo (for example on Railway): a fresh fictional database at each start, and an access code. */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createThrottle } from '../auth/throttle.ts';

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

const MINUTE_MS = 60_000;

/**
 * Wrong access codes: five from one client within 15 minutes lock that client out for 15 minutes;
 * fifty from everyone together lock every client out for 15 minutes.
 */
export const DEMO_CODE_RULES = {
  perClient: { limit: 5, windowMs: 15 * MINUTE_MS, lockMs: 15 * MINUTE_MS },
  overall: { limit: 50, windowMs: 15 * MINUTE_MS, lockMs: 15 * MINUTE_MS },
};

let codeThrottle = createThrottle(DEMO_CODE_RULES.perClient, DEMO_CODE_RULES.overall);

/** Tests start each case with no counted failures. */
export function resetDemoCodeThrottle(): void {
  codeThrottle = createThrottle(DEMO_CODE_RULES.perClient, DEMO_CODE_RULES.overall);
}

export type CodeCheck = 'right' | 'wrong' | { locked: number };

/**
 * Checks a typed access code for one client. While the client, or everyone, is locked out the code
 * is not compared and the answer is the seconds left to wait.
 */
export function checkDemoAccessCode(
  client: string,
  typed: string | null,
  now = Date.now(),
): CodeCheck {
  const wait = codeThrottle.waitFor(client, now);
  if (wait > 0) {
    return { locked: Math.ceil(wait / 1000) };
  }
  if (demoAccessCodeMatches(typed)) {
    codeThrottle.succeed(client);
    return 'right';
  }
  codeThrottle.fail(client, now);
  return 'wrong';
}

const TICKET_MS = 10 * MINUTE_MS;
const MAX_TICKETS = 1000;
const tickets = new Map<string, number>();

/** After a right code, the picker of sample users carries this ticket; only its hash is kept. */
export function issueDemoTicket(now = Date.now()): string {
  for (const [hash, expires] of tickets) {
    if (expires <= now || tickets.size >= MAX_TICKETS) {
      tickets.delete(hash);
    }
  }
  const ticket = randomBytes(32).toString('hex');
  tickets.set(sha256(ticket).toString('hex'), now + TICKET_MS);
  return ticket;
}

/** Whether a ticket from the picker is one this server issued and has not yet expired. */
export function demoTicketValid(ticket: string | null, now = Date.now()): boolean {
  const expires = ticket ? tickets.get(sha256(ticket).toString('hex')) : undefined;
  return expires !== undefined && expires > now;
}
