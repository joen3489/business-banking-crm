import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { Actor } from '../auth/actor.ts';
import { requireManages, unitOfUser } from '../auth/scope.ts';
import type { Sight } from '../auth/sight.ts';
import { AppError } from '../errors.ts';
import { defineCommand } from './gateway.ts';
import type { CommandRegistry } from './gateway.ts';
import {
  MANAGERS,
  WRITERS,
  idField,
  insertRow,
  optionalId,
  optionalText,
  outcome,
  reload,
  requireRow,
  updateRow,
  versionOf,
} from './shared.ts';
import type { Row } from './shared.ts';

export type ProspectListRow = Row & {
  name: string;
  description: string | null;
  owner_user_id: string;
  archived_at: string | null;
  unit_id: string;
};

const isManager = (actor: Actor): boolean => (MANAGERS as readonly string[]).includes(actor.role);

/** Whether a manager's own line (every unit for an admin) holds this unit. */
export function managesUnit(sight: Sight, unitId: string): boolean {
  return sight.manages === 'all' || sight.manages.includes(unitId);
}

type ListScope = { owner_user_id: string; unit_id: string };

/** Who may change a list and its entries: its owner, or a manager whose line holds its team. */
export function mayChangeList(sight: Sight, actor: Actor, list: ListScope): boolean {
  return list.owner_user_id === actor.id || (isManager(actor) && managesUnit(sight, list.unit_id));
}

/** Who may open a list: its owner, a manager of its team, or an analyst (within their sight). */
export function mayViewList(sight: Sight, actor: Actor, list: ListScope): boolean {
  return actor.role === 'analyst' || mayChangeList(sight, actor, list);
}

export function requireProspectList(db: DatabaseSync, id: string): ProspectListRow {
  return requireRow<ProspectListRow>(db, 'prospect_lists', id, 'Prospect list');
}

/** A list the actor may change and that is still active. */
export function requireChangeableList(
  db: DatabaseSync,
  actor: Actor,
  sight: Sight,
  id: string,
  allowArchived = false,
): ProspectListRow {
  const list = requireProspectList(db, id);
  if (!mayChangeList(sight, actor, list)) {
    throw new AppError(403, "Only the list's owner or a manager of its team can change this list");
  }
  if (list.archived_at && !allowArchived) {
    throw new AppError(409, 'This list is archived');
  }
  return list;
}

const nameField = z.string().trim().min(1, 'Enter a name').max(120);

const create = defineCommand({
  schema: z.strictObject({
    name: nameField,
    description: optionalText(1000),
    ownerId: optionalId,
  }),
  roles: WRITERS,
  handler: ({ db, actor, sight, input, now }) => {
    const ownerId = input.ownerId ?? actor.id;
    if (ownerId !== actor.id && !isManager(actor)) {
      throw new AppError(403, 'Only a manager can make a list for someone else');
    }
    requireRow(db, 'users', ownerId, 'Owner');
    if (ownerId !== actor.id) {
      requireManages(sight, unitOfUser(db, ownerId));
    }
    const id = insertRow(db, 'prospect_lists', now, {
      name: input.name,
      description: input.description,
      owner_user_id: ownerId,
    });
    return outcome('prospect_list', id, null, requireProspectList(db, id));
  },
});

const rename = defineCommand({
  schema: z.strictObject({ id: idField, name: nameField, description: optionalText(1000) }),
  roles: WRITERS,
  currentVersion: versionOf('prospect_lists'),
  handler: ({ db, actor, sight, input, now }) => {
    const before = requireChangeableList(db, actor, sight, input.id);
    updateRow(db, 'prospect_lists', input.id, now, {
      name: input.name,
      description: input.description,
    });
    return reload(db, 'prospect_lists', 'prospect_list', input.id, before);
  },
});

const archive = defineCommand({
  schema: z.strictObject({ id: idField }),
  roles: WRITERS,
  currentVersion: versionOf('prospect_lists'),
  handler: ({ db, actor, sight, input, now }) => {
    const before = requireChangeableList(db, actor, sight, input.id);
    updateRow(db, 'prospect_lists', input.id, now, { archived_at: now });
    return reload(db, 'prospect_lists', 'prospect_list', input.id, before);
  },
});

const restore = defineCommand({
  schema: z.strictObject({ id: idField }),
  roles: WRITERS,
  currentVersion: versionOf('prospect_lists'),
  handler: ({ db, actor, sight, input, now }) => {
    const before = requireChangeableList(db, actor, sight, input.id, true);
    if (!before.archived_at) {
      throw new AppError(409, 'This list is not archived');
    }
    updateRow(db, 'prospect_lists', input.id, now, { archived_at: null });
    return reload(db, 'prospect_lists', 'prospect_list', input.id, before);
  },
});

export const prospectListCommands: CommandRegistry = {
  'prospectList.create': create,
  'prospectList.rename': rename,
  'prospectList.archive': archive,
  'prospectList.restore': restore,
};
