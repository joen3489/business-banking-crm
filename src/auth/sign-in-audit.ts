import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { runCommand } from '../commands/index.ts';
import { SIGN_IN_ACTOR } from './actor.ts';
import type { Actor } from './actor.ts';

export type SignInEventInput = {
  event: 'refused' | 'demoCodeRefused' | 'signedOut';
  reason?: string;
  client?: string;
  email?: string;
  userId?: string;
};

/**
 * Records a sign-in event in the audit log through the gateway. A failure to record never changes
 * what the person sees; it is reported on the server log by name.
 */
export function recordSignInEvent(
  db: DatabaseSync,
  input: SignInEventInput,
  actor: Actor = SIGN_IN_ACTOR,
): void {
  try {
    runCommand(db, actor, { command: 'signIn.event', idempotencyKey: randomUUID(), input });
  } catch (error) {
    console.error('Could not record a sign-in event', error instanceof Error ? error.name : '');
  }
}
