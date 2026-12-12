import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { Actor } from '../auth/actor.ts';
import { linkActivity, linkAudit, linkImplied, insertActivity } from './activity-store.ts';
import type { LinkKey } from './activity-store.ts';
import { AppError } from '../errors.ts';
import { defineCommand } from './gateway.ts';
import type { CommandRegistry } from './gateway.ts';
import { ADMIN_ONLY, idField, optionalText, outcome, requireRow } from './shared.ts';
import type { Row } from './shared.ts';

const ids = z.array(idField).default([]);

const schema = z.strictObject({
  kind: z.enum(['note', 'call', 'meeting', 'email']),
  occurredAt: z.iso.datetime(),
  subject: optionalText(200),
  body: optionalText(20000),
  ownerId: idField,
  companyIds: ids,
  contactIds: ids,
  dealIds: ids,
});

type Input = z.infer<typeof schema>;

const GROUPS: [keyof Pick<Input, 'companyIds' | 'contactIds' | 'dealIds'>, LinkKey][] = [
  ['companyIds', 'companyId'],
  ['contactIds', 'contactId'],
  ['dealIds', 'dealId'],
];

/** Where the activity lands when no deal pulls it elsewhere: the team of the person who logged it. */
function ownerUnit(db: DatabaseSync, ownerId: string): string | null {
  const row = db.prepare('SELECT unit_id FROM users WHERE id = ?').get(ownerId) as
    { unit_id: string | null } | undefined;
  return row?.unit_id ?? null;
}

/**
 * One activity from a history file. It keeps the file's date and its owner (the author), says it was
 * imported, and is stamped with its owner's team; a first deal link then moves it to that deal's team,
 * so a note on a walled team's deal never reaches the commons.
 */
const importActivity = defineCommand({
  schema,
  roles: ADMIN_ONLY,
  handler: ({ db, actor, input, now }) => {
    if (!actor.id.startsWith('import:')) {
      throw new AppError(403, 'Only an import writes an activity under another person');
    }
    const author: Actor = { ...actor, id: input.ownerId };
    const first = Object.fromEntries(
      GROUPS.map(([group, key]) => [key, input[group][0] ?? null]),
    ) as Partial<Record<LinkKey, string | null>>;
    const id = insertActivity(db, author, now, {
      kind: input.kind,
      occurredAt: input.occurredAt,
      subject: input.subject,
      body: input.body,
      origin: 'import',
      linkSource: 'manual',
      unitId: ownerUnit(db, input.ownerId),
      targets: first,
    });
    for (const [group, key] of GROUPS) {
      for (const recordId of input[group].slice(1)) {
        linkActivity(db, author, now, id, key, recordId, 'manual');
        linkImplied(db, author, now, id, key, recordId);
      }
    }
    const after = requireRow<Row>(db, 'activities', id, 'Activity');
    return { ...outcome('activity', id, null, after), related: linkAudit(db, id) };
  },
});

export const importHistoryCommands: CommandRegistry = { 'import.activity': importActivity };
