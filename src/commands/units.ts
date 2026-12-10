import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { ROOT_UNIT_ID } from '../auth/sight.ts';
import { AppError } from '../errors.ts';
import { defineCommand } from './gateway.ts';
import type { CommandRegistry } from './gateway.ts';
import {
  ADMIN_ONLY,
  findRow,
  idField,
  insertRow,
  outcome,
  refuseIf,
  reload,
  requireRow,
  updateRow,
  versionOf,
} from './shared.ts';
import type { Row } from './shared.ts';

/** The root counts as level 1, so a unit at level 6 may have no children. */
export const MAX_UNIT_DEPTH = 6;

const nameField = z.string().trim().min(1).max(120);

export type UnitRow = Row & {
  parent_id: string | null;
  name: string;
  segregated: number;
  archived_at: string | null;
};

type Tree = Map<string, string | null>;

function loadTree(db: DatabaseSync): Tree {
  const rows = db.prepare('SELECT id, parent_id FROM units').all() as {
    id: string;
    parent_id: string | null;
  }[];
  return new Map(rows.map((row) => [row.id, row.parent_id]));
}

/** The unit and its ancestors, nearest first. The walk stops if the stored tree were ever cyclic. */
function lineOf(tree: Tree, unitId: string): string[] {
  const line: string[] = [];
  for (let at: string | null | undefined = unitId; at && !line.includes(at);) {
    line.push(at);
    at = tree.get(at);
  }
  return line;
}

/** Levels in the subtree under a unit, counting the unit itself as one. */
function heightOf(tree: Tree, unitId: string): number {
  let deepest = 1;
  for (const id of tree.keys()) {
    const at = lineOf(tree, id).indexOf(unitId);
    deepest = at >= 0 ? Math.max(deepest, at + 1) : deepest;
  }
  return deepest;
}

function requireUnit(db: DatabaseSync, id: string): UnitRow {
  return requireRow<UnitRow>(db, 'units', id, 'Team');
}

function requireOpenParent(db: DatabaseSync, parentId: string): void {
  const parent = findRow<UnitRow>(db, 'units', parentId);
  if (!parent || parent.archived_at) {
    throw new AppError(400, 'Choose a team that exists and is not archived');
  }
}

function requireDepth(tree: Tree, parentId: string, subtreeHeight: number): void {
  if (lineOf(tree, parentId).length + subtreeHeight > MAX_UNIT_DEPTH) {
    throw new AppError(400, `Teams can be nested at most ${MAX_UNIT_DEPTH} levels deep`);
  }
}

function requireNotRoot(unit: UnitRow, action: string): void {
  if (unit.id === ROOT_UNIT_ID) {
    throw new AppError(400, `The top team cannot be ${action}`);
  }
}

export const unitCreate = defineCommand({
  schema: z.strictObject({ name: nameField, parentId: idField }),
  roles: ADMIN_ONLY,
  handler: ({ db, input, now }) => {
    requireOpenParent(db, input.parentId);
    requireDepth(loadTree(db), input.parentId, 1);
    const id = insertRow(db, 'units', now, { name: input.name, parent_id: input.parentId });
    return reload(db, 'units', 'unit', id, null);
  },
});

export const unitRename = defineCommand({
  schema: z.strictObject({ id: idField, name: nameField }),
  roles: ADMIN_ONLY,
  currentVersion: versionOf('units'),
  handler: ({ db, input, now }) => {
    const before = requireUnit(db, input.id);
    updateRow(db, 'units', before.id, now, { name: input.name });
    return reload(db, 'units', 'unit', before.id, before);
  },
});

/** A move must not turn two linked teams into a team and its own ancestor, which `unitLink.set` forbids. */
function requireLinksStaySideBySide(
  db: DatabaseSync,
  tree: Tree,
  moved: UnitRow,
  parentId: string,
): void {
  const after: Tree = new Map(tree).set(moved.id, parentId);
  const links = db.prepare('SELECT unit_a_id, unit_b_id FROM unit_links').all() as {
    unit_a_id: string;
    unit_b_id: string;
  }[];
  const clash = links.find(
    (link) =>
      lineOf(after, link.unit_a_id).includes(link.unit_b_id) ||
      lineOf(after, link.unit_b_id).includes(link.unit_a_id),
  );
  if (clash) {
    const names = [clash.unit_a_id, clash.unit_b_id].map((id) => requireUnit(db, id).name);
    throw new AppError(
      409,
      `This move would put ${names[0]} above or below ${names[1]}, and the two teams are linked. Remove the link first`,
    );
  }
}

export const unitMove = defineCommand({
  schema: z.strictObject({ id: idField, parentId: idField }),
  roles: ADMIN_ONLY,
  currentVersion: versionOf('units'),
  handler: ({ db, input, now }) => {
    const before = requireUnit(db, input.id);
    requireNotRoot(before, 'moved');
    requireOpenParent(db, input.parentId);
    const tree = loadTree(db);
    if (lineOf(tree, input.parentId).includes(before.id)) {
      throw new AppError(400, 'A team cannot move under itself or one of its own sub-teams');
    }
    requireDepth(tree, input.parentId, heightOf(tree, before.id));
    requireLinksStaySideBySide(db, tree, before, input.parentId);
    updateRow(db, 'units', before.id, now, { parent_id: input.parentId });
    return reload(db, 'units', 'unit', before.id, before);
  },
});

export const unitSetSegregated = defineCommand({
  schema: z.strictObject({ id: idField, segregated: z.boolean() }),
  roles: ADMIN_ONLY,
  currentVersion: versionOf('units'),
  handler: ({ db, input, now }) => {
    const before = requireUnit(db, input.id);
    requireNotRoot(before, 'walled off; it is the shared commons');
    updateRow(db, 'units', before.id, now, { segregated: input.segregated ? 1 : 0 });
    return reload(db, 'units', 'unit', before.id, before);
  },
});

export const unitArchive = defineCommand({
  schema: z.strictObject({ id: idField }),
  roles: ADMIN_ONLY,
  currentVersion: versionOf('units'),
  handler: ({ db, input, now }) => {
    const before = requireUnit(db, input.id);
    requireNotRoot(before, 'archived');
    if (before.archived_at) {
      throw new AppError(409, 'This team is already archived');
    }
    refuseIf(
      db,
      "SELECT 1 FROM users WHERE unit_id = ? AND status = 'active'",
      [before.id],
      409,
      'Move this team’s people to another team before archiving it',
    );
    refuseIf(
      db,
      'SELECT 1 FROM units WHERE parent_id = ? AND archived_at IS NULL',
      [before.id],
      409,
      'Archive or move the teams under this team first',
    );
    updateRow(db, 'units', before.id, now, { archived_at: now });
    return reload(db, 'units', 'unit', before.id, before);
  },
});

export const unitRestore = defineCommand({
  schema: z.strictObject({ id: idField }),
  roles: ADMIN_ONLY,
  currentVersion: versionOf('units'),
  handler: ({ db, input, now }) => {
    const before = requireUnit(db, input.id);
    if (!before.archived_at) {
      throw new AppError(409, 'This team is not archived');
    }
    requireOpenParent(db, before.parent_id ?? ROOT_UNIT_ID);
    updateRow(db, 'units', before.id, now, { archived_at: null });
    return reload(db, 'units', 'unit', before.id, before);
  },
});

type LinkRow = Row & { unit_a_id: string; unit_b_id: string; effect: string };

/** A link joins two teams side by side: a team and its own ancestor already see each other. */
function requireSideBySide(db: DatabaseSync, firstId: string, secondId: string): void {
  if (firstId === secondId) {
    throw new AppError(400, 'Choose two different teams');
  }
  const tree = loadTree(db);
  if (lineOf(tree, firstId).includes(secondId) || lineOf(tree, secondId).includes(firstId)) {
    throw new AppError(400, 'A team cannot be linked to the team above it or below it');
  }
}

/** Makes a share or block between two teams, or changes the one they already have. */
export const unitLinkSet = defineCommand({
  schema: z.strictObject({
    unitAId: idField,
    unitBId: idField,
    effect: z.enum(['share', 'block']),
  }),
  roles: ADMIN_ONLY,
  handler: ({ db, actor, input, now }) => {
    requireUnit(db, input.unitAId);
    requireUnit(db, input.unitBId);
    requireSideBySide(db, input.unitAId, input.unitBId);
    const ordered = [input.unitAId, input.unitBId].sort();
    const existing = db
      .prepare('SELECT * FROM unit_links WHERE unit_a_id = ? AND unit_b_id = ?')
      .get(...ordered) as LinkRow | undefined;
    if (existing) {
      updateRow(db, 'unit_links', existing.id, now, { effect: input.effect });
      return reload(db, 'unit_links', 'unit_link', existing.id, existing);
    }
    const id = insertRow(db, 'unit_links', now, {
      unit_a_id: ordered[0] as string,
      unit_b_id: ordered[1] as string,
      effect: input.effect,
      created_by: actor.id,
    });
    return reload(db, 'unit_links', 'unit_link', id, null);
  },
});

export const unitLinkRemove = defineCommand({
  schema: z.strictObject({ id: idField }),
  roles: ADMIN_ONLY,
  currentVersion: versionOf('unit_links'),
  handler: ({ db, input }) => {
    const before = requireRow<LinkRow>(db, 'unit_links', input.id, 'Link');
    db.prepare('DELETE FROM unit_links WHERE id = ?').run(before.id);
    return outcome('unit_link', before.id, before, null);
  },
});

export const unitCommands: CommandRegistry = {
  'unit.create': unitCreate,
  'unit.rename': unitRename,
  'unit.move': unitMove,
  'unit.setSegregated': unitSetSegregated,
  'unit.archive': unitArchive,
  'unit.restore': unitRestore,
  'unitLink.set': unitLinkSet,
  'unitLink.remove': unitLinkRemove,
};
