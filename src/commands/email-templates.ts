import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { Actor } from '../auth/actor.ts';
import { AppError } from '../errors.ts';
import { defineCommand } from './gateway.ts';
import {
  WRITERS,
  idField,
  insertRow,
  refuseIf,
  reload,
  requireRow,
  updateRow,
  versionOf,
} from './shared.ts';
import type { Row } from './shared.ts';

const TABLE = 'email_templates';
const textFields = {
  name: z.string().trim().min(1).max(120),
  subject: z.string().trim().max(500).default(''),
  body: z.string().max(20_000).default(''),
};

export type TemplateRow = Row & {
  name: string;
  subject: string;
  body: string;
  scope: 'shared' | 'personal';
  owner_user_id: string | null;
  archived_at: string | null;
};

const isManager = (actor: Actor) => actor.role === 'admin' || actor.role === 'manager';

/** A personal template is private: another banker's reads as missing. A shared one needs a manager to change. */
function ownTemplate(db: DatabaseSync, actor: Actor, id: string): TemplateRow {
  const row = requireRow<TemplateRow>(db, TABLE, id, 'Template');
  if (row.scope === 'personal' && row.owner_user_id !== actor.id) {
    throw new AppError(404, 'Template not found');
  }
  if (row.scope === 'shared' && !isManager(actor)) {
    throw new AppError(403, 'Only admins and managers change shared templates');
  }
  return row;
}

function requireFreeName(db: DatabaseSync, owner: string | null, name: string, exceptId = '') {
  refuseIf(
    db,
    `SELECT 1 FROM email_templates
     WHERE lower(name) = lower(?) AND coalesce(owner_user_id, '') = ? AND archived_at IS NULL AND id <> ?`,
    [name, owner ?? '', exceptId],
    409,
    'A template with that name already exists.',
  );
}

export const emailTemplateCreate = defineCommand({
  schema: z.strictObject({ ...textFields, scope: z.enum(['shared', 'personal']) }),
  roles: WRITERS,
  handler: ({ db, actor, input, now }) => {
    if (input.scope === 'shared' && !isManager(actor)) {
      throw new AppError(403, 'Only admins and managers create shared templates');
    }
    const owner = input.scope === 'personal' ? actor.id : null;
    requireFreeName(db, owner, input.name);
    const id = insertRow(db, TABLE, now, {
      name: input.name,
      subject: input.subject,
      body: input.body,
      scope: input.scope,
      owner_user_id: owner,
    });
    return reload(db, TABLE, 'email_template', id, null);
  },
});

export const emailTemplateUpdate = defineCommand({
  schema: z.strictObject({ id: idField, ...textFields }),
  roles: WRITERS,
  currentVersion: versionOf(TABLE),
  handler: ({ db, actor, input, now }) => {
    const before = ownTemplate(db, actor, input.id);
    requireFreeName(db, before.owner_user_id, input.name, input.id);
    updateRow(db, TABLE, input.id, now, {
      name: input.name,
      subject: input.subject,
      body: input.body,
    });
    return reload(db, TABLE, 'email_template', input.id, before);
  },
});

function setArchived(archive: boolean) {
  return defineCommand({
    schema: z.strictObject({ id: idField }),
    roles: WRITERS,
    currentVersion: versionOf(TABLE),
    handler: ({ db, actor, input, now }) => {
      const before = ownTemplate(db, actor, input.id);
      updateRow(db, TABLE, input.id, now, { archived_at: archive ? now : null });
      return reload(db, TABLE, 'email_template', input.id, before);
    },
  });
}

export const emailTemplateCommands = {
  'emailTemplate.create': emailTemplateCreate,
  'emailTemplate.update': emailTemplateUpdate,
  'emailTemplate.archive': setArchived(true),
  'emailTemplate.restore': setArchived(false),
};
