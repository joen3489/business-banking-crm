import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { Actor } from '../auth/actor.ts';
import { requireManages } from '../auth/scope.ts';
import type { Sight } from '../auth/sight.ts';
import { VIEW_LISTS, cleanViewQuery } from '../domain/saved-views.ts';
import type { ViewList } from '../domain/saved-views.ts';
import { AppError } from '../errors.ts';
import { defineCommand } from './gateway.ts';
import type { CommandRegistry } from './gateway.ts';
import {
  ALL_STAFF,
  idField,
  insertRow,
  refuseIf,
  reload,
  requireRow,
  updateRow,
  versionOf,
} from './shared.ts';
import type { Row } from './shared.ts';

const TABLE = 'saved_views';

type SavedViewRow = Row & {
  owner_id: string;
  list_name: ViewList;
  name: string;
  archived_at: string | null;
};

const nameField = z.string().trim().min(1).max(60);
const sharedUnit = z.string().min(1).nullish().default(null);

/** The owner or an admin may change a view; an archived view is gone for everyone. */
function ownView(db: DatabaseSync, actor: Actor, id: string): SavedViewRow {
  const row = requireRow<SavedViewRow>(db, TABLE, id, 'Saved view');
  if (row.archived_at !== null || (row.owner_id !== actor.id && actor.role !== 'admin')) {
    throw new AppError(404, 'Saved view not found');
  }
  return row;
}

function requireFreeName(
  db: DatabaseSync,
  owner: string,
  list: string,
  name: string,
  exceptId = '',
) {
  refuseIf(
    db,
    `SELECT 1 FROM saved_views WHERE owner_id = ? AND list_name = ? AND lower(name) = lower(?)
       AND archived_at IS NULL AND id <> ?`,
    [owner, list, name, exceptId],
    409,
    'You already have a view with that name.',
  );
}

/** Only an admin, or a manager for a team on their own line, shares a view with a team. */
function checkSharing(db: DatabaseSync, actor: Actor, sight: Sight, unitId: string | null): void {
  if (unitId === null) {
    return;
  }
  if (actor.role !== 'admin' && actor.role !== 'manager') {
    throw new AppError(403, 'Only admins and managers share a view with a team.');
  }
  const unit = db.prepare('SELECT archived_at FROM units WHERE id = ?').get(unitId) as
    { archived_at: string | null } | undefined;
  if (!unit || unit.archived_at !== null) {
    throw new AppError(404, 'Team not found');
  }
  requireManages(sight, unitId);
}

export const savedViewCreate = defineCommand({
  schema: z.strictObject({
    list: z.enum(VIEW_LISTS),
    name: nameField,
    query: z.string().max(1000),
    sharedUnitId: sharedUnit,
  }),
  roles: ALL_STAFF,
  handler: ({ db, actor, input, now, sight }) => {
    const query = cleanViewQuery(input.list, input.query);
    checkSharing(db, actor, sight, input.sharedUnitId);
    requireFreeName(db, actor.id, input.list, input.name);
    const id = insertRow(db, TABLE, now, {
      owner_id: actor.id,
      list_name: input.list,
      name: input.name,
      query,
      shared_unit_id: input.sharedUnitId,
    });
    return reload(db, TABLE, 'saved_view', id, null);
  },
});

export const savedViewRename = defineCommand({
  schema: z.strictObject({ id: idField, name: nameField }),
  roles: ALL_STAFF,
  currentVersion: versionOf(TABLE),
  handler: ({ db, actor, input, now }) => {
    const before = ownView(db, actor, input.id);
    requireFreeName(db, before.owner_id, before.list_name, input.name, input.id);
    updateRow(db, TABLE, input.id, now, { name: input.name });
    return reload(db, TABLE, 'saved_view', input.id, before);
  },
});

export const savedViewShare = defineCommand({
  schema: z.strictObject({ id: idField, sharedUnitId: sharedUnit }),
  roles: ALL_STAFF,
  currentVersion: versionOf(TABLE),
  handler: ({ db, actor, input, now, sight }) => {
    const before = ownView(db, actor, input.id);
    checkSharing(db, actor, sight, input.sharedUnitId);
    updateRow(db, TABLE, input.id, now, { shared_unit_id: input.sharedUnitId });
    return reload(db, TABLE, 'saved_view', input.id, before);
  },
});

export const savedViewDelete = defineCommand({
  schema: z.strictObject({ id: idField }),
  roles: ALL_STAFF,
  currentVersion: versionOf(TABLE),
  handler: ({ db, actor, input, now }) => {
    const before = ownView(db, actor, input.id);
    updateRow(db, TABLE, input.id, now, { archived_at: now });
    return reload(db, TABLE, 'saved_view', input.id, before);
  },
});

export const savedViewCommands: CommandRegistry = {
  'savedView.create': savedViewCreate,
  'savedView.rename': savedViewRename,
  'savedView.share': savedViewShare,
  'savedView.delete': savedViewDelete,
};
