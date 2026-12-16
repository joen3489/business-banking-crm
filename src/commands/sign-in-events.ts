import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { SIGN_IN_ACTOR } from '../auth/actor.ts';
import { AppError } from '../errors.ts';
import { defineCommand } from './gateway.ts';
import type { CommandRegistry } from './gateway.ts';
import { ALL_STAFF } from './shared.ts';

/** Refused sign-ins, wrong demo access codes and sign-outs. Never a code, token or password. */
export const SIGN_IN_EVENTS = ['refused', 'demoCodeRefused', 'signedOut'] as const;

const eventSchema = z.strictObject({
  event: z.enum(SIGN_IN_EVENTS),
  /** The refusal's code, such as `no_access` or `account_disabled`. */
  reason: z
    .string()
    .regex(/^[a-z_]{1,40}$/)
    .default(''),
  /** The address the request came from (see `clientAddress`). */
  client: z.string().max(64).default(''),
  email: z.string().trim().toLowerCase().max(320).default(''),
  userId: z.string().max(100).default(''),
});

/**
 * Writes one audit row for a sign-in event. Only the sign-in flow writes refusals; a signed-in person
 * writes their own sign-out. The JSON command API refuses it.
 */
export const signInEvent = defineCommand({
  schema: eventSchema,
  roles: ALL_STAFF,
  internal: true,
  handler: ({ actor, input, now }) => {
    const fromSignIn = actor.id === SIGN_IN_ACTOR.id;
    if (!fromSignIn && input.event !== 'signedOut') {
      throw new AppError(403, 'Only the sign-in flow records refusals');
    }
    const userId = fromSignIn ? input.userId : actor.id;
    const after = { ...input, userId, at: now };
    const id = randomUUID();
    return {
      recordType: 'sign_in_event',
      recordId: id,
      before: null,
      after,
      result: { id, version: 1 },
    };
  },
});

export const signInEventCommands: CommandRegistry = { 'signIn.event': signInEvent };
