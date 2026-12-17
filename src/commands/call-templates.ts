import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { CALL_TYPE_KEYS } from '../domain/call-types.ts';
import { defineCommand } from './gateway.ts';
import type { CommandRegistry } from './gateway.ts';
import {
  MANAGERS,
  idField,
  insertRow,
  refuseIf,
  reload,
  requireRow,
  updateRow,
  versionOf,
} from './shared.ts';
import type { Row } from './shared.ts';

const TABLE = 'call_templates';

export type CallTemplateRow = Row & {
  name: string;
  body: string;
  call_type: string | null;
  archived_at: string | null;
};

const fields = {
  name: z.string().trim().min(1).max(120),
  body: z
    .string()
    .max(20_000)
    .nullish()
    .transform((value) => value ?? ''),
  callType: z
    .enum(CALL_TYPE_KEYS)
    .nullish()
    .transform((value) => value ?? null),
};

function requireFreeName(db: DatabaseSync, name: string, exceptId = ''): void {
  refuseIf(
    db,
    `SELECT 1 FROM call_templates
     WHERE lower(name) = lower(?) AND archived_at IS NULL AND id <> ?`,
    [name, exceptId],
    409,
    'A call report template with that name already exists.',
  );
}

/** A shared outline for call and meeting notes; admins and managers manage them, like shared email templates. */
export const callTemplateCreate = defineCommand({
  schema: z.strictObject(fields),
  roles: MANAGERS,
  handler: ({ db, input, now }) => {
    requireFreeName(db, input.name);
    const id = insertRow(db, TABLE, now, {
      name: input.name,
      body: input.body,
      call_type: input.callType,
    });
    return reload(db, TABLE, 'call_template', id, null);
  },
});

export const callTemplateUpdate = defineCommand({
  schema: z.strictObject({ id: idField, ...fields }),
  roles: MANAGERS,
  currentVersion: versionOf(TABLE),
  handler: ({ db, input, now }) => {
    const before = requireRow<CallTemplateRow>(db, TABLE, input.id, 'Template');
    requireFreeName(db, input.name, input.id);
    updateRow(db, TABLE, input.id, now, {
      name: input.name,
      body: input.body,
      call_type: input.callType,
    });
    return reload(db, TABLE, 'call_template', input.id, before);
  },
});

function setArchived(archive: boolean) {
  return defineCommand({
    schema: z.strictObject({ id: idField }),
    roles: MANAGERS,
    currentVersion: versionOf(TABLE),
    handler: ({ db, input, now }) => {
      const before = requireRow<CallTemplateRow>(db, TABLE, input.id, 'Template');
      if (!archive) {
        requireFreeName(db, before.name, before.id);
      }
      updateRow(db, TABLE, input.id, now, { archived_at: archive ? now : null });
      return reload(db, TABLE, 'call_template', input.id, before);
    },
  });
}

/** The active templates, by name, for the log forms. */
export function activeCallTemplates(db: DatabaseSync): CallTemplateRow[] {
  return db
    .prepare(`SELECT * FROM ${TABLE} WHERE archived_at IS NULL ORDER BY name COLLATE NOCASE, id`)
    .all() as CallTemplateRow[];
}

export const callTemplateCommands: CommandRegistry = {
  'callTemplate.create': callTemplateCreate,
  'callTemplate.update': callTemplateUpdate,
  'callTemplate.archive': setArchived(true),
  'callTemplate.restore': setArchived(false),
};
