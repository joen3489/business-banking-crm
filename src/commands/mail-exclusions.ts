import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../errors.ts';
import { isEmail, normalizeEmail } from '../domain/normalize.ts';
import { defineCommand } from './gateway.ts';
import { WRITERS, idField } from './shared.ts';

const DOMAIN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

type Exclusion = { kind: 'address' | 'domain'; value: string };

/** An email address or a domain (with or without a leading @). */
function parseExclusion(text: string): Exclusion | null {
  const value = normalizeEmail(text).replace(/^@/, '');
  if (isEmail(value)) {
    return { kind: 'address', value };
  }
  return DOMAIN.test(value) ? { kind: 'domain', value } : null;
}

/** Adds an address or domain the signed-in banker's mail is never logged for. */
export const mailExclusionAdd = defineCommand({
  schema: z.strictObject({ value: z.string().trim().min(1).max(320) }),
  roles: WRITERS,
  handler: ({ db, actor, input, now }) => {
    const parsed = parseExclusion(input.value);
    if (!parsed) {
      throw new AppError(400, 'Enter an email address or a domain such as example.com');
    }
    const id = randomUUID();
    try {
      db.prepare(
        'INSERT INTO mail_exclusions (id, user_id, kind, value, created_at) VALUES (?, ?, ?, ?, ?)',
      ).run(id, actor.id, parsed.kind, parsed.value, now);
    } catch {
      throw new AppError(409, 'That address or domain is already excluded');
    }
    const after = { id, version: 1, user_id: actor.id, ...parsed };
    const result = { id, version: 1 };
    return { recordType: 'mail_exclusion', recordId: id, before: null, after, result };
  },
});

type ExclusionRow = { id: string; user_id: string; kind: string; value: string };

/** Removes one of the signed-in banker's own exclusions; another banker's reads as missing. */
export const mailExclusionRemove = defineCommand({
  schema: z.strictObject({ id: idField }),
  roles: WRITERS,
  handler: ({ db, actor, input }) => {
    const before = db.prepare('SELECT * FROM mail_exclusions WHERE id = ?').get(input.id) as
      ExclusionRow | undefined;
    if (before?.user_id !== actor.id) {
      throw new AppError(404, 'Exclusion not found');
    }
    db.prepare('DELETE FROM mail_exclusions WHERE id = ?').run(input.id);
    const result = { id: input.id, version: 1 };
    return { recordType: 'mail_exclusion', recordId: input.id, before, after: null, result };
  },
});

export const mailExclusionCommands = {
  'mailExclusion.add': mailExclusionAdd,
  'mailExclusion.remove': mailExclusionRemove,
};
