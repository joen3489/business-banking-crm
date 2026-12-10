import type { DatabaseSync } from 'node:sqlite';
import type { Actor, Role } from './actor.ts';

/** The open commons every user and every record starts in. Created by the migration; never walled. */
export const ROOT_UNIT_ID = '00000000-0000-4000-8000-000000000001';

/**
 * What one person may see of the credit union's work, computed from the unit tree. It is a plain
 * value: build it once per request (`sightOf`) and hand it to every read.
 */
export type Sight = {
  userId: string;
  /** The viewer's home unit. */
  homeUnitId: string;
  /** True when every unit is visible. Readers then add no restriction at all. */
  all: boolean;
  /** Every visible unit. Ask `unitVisible`, never this list, because it is empty for system actors. */
  unitIds: readonly string[];
  /** Units where manager-only actions on work are allowed: `'all'` for admins and system actors. */
  manages: readonly string[] | 'all';
};

export type UnitRow = { id: string; parentId: string | null; segregated: boolean };
export type LinkRow = { unitAId: string; unitBId: string; effect: 'share' | 'block' };
export type SightUser = { userId: string; role: Role | 'anonymous'; homeUnitId: string };

export function unitVisible(sight: Sight, unitId: string): boolean {
  return sight.all || sight.unitIds.includes(unitId);
}

/** Sees and manages everything: system runners (mail sync, sequences, imports) and the migration of data. */
export const SYSTEM_SIGHT: Sight = {
  userId: 'system',
  homeUnitId: ROOT_UNIT_ID,
  all: true,
  unitIds: [],
  manages: 'all',
};

type Tree = {
  parentOf: Map<string, string | null>;
  walled: Set<string>;
};

/** `covers(x, unit)`: x is the unit itself or one of its ancestors. */
function covers(tree: Tree, ancestor: string, unit: string): boolean {
  for (let at: string | null | undefined = unit; at; at = tree.parentOf.get(at)) {
    if (at === ancestor) {
      return true;
    }
  }
  return false;
}

/** The nearest unit that covers this one and is segregated, or the root. */
function wallOf(tree: Tree, unit: string): string {
  for (let at: string | null | undefined = unit; at; at = tree.parentOf.get(at)) {
    if (tree.walled.has(at)) {
      return at;
    }
  }
  return ROOT_UNIT_ID;
}

/** Whether one end of a link reaches `unit`: it covers it from inside the same compartment. */
function reaches(tree: Tree, end: string, unit: string): boolean {
  return covers(tree, end, unit) && wallOf(tree, end) === wallOf(tree, unit);
}

function linkApplies(tree: Tree, link: LinkRow, viewer: string, row: string): boolean {
  const forward = reaches(tree, link.unitAId, viewer) && reaches(tree, link.unitBId, row);
  return forward || (reaches(tree, link.unitBId, viewer) && reaches(tree, link.unitAId, row));
}

type Rule = (viewer: string, row: string) => boolean;

/** The rule of docs/teams.md, first matching line wins. Admins never reach it. */
function ruleFor(tree: Tree, links: readonly LinkRow[], role: string): Rule {
  const applies = (effect: string, viewer: string, row: string) =>
    links.some((link) => link.effect === effect && linkApplies(tree, link, viewer, row));
  return (viewer, row) => {
    if (applies('block', viewer, row)) {
      return false;
    }
    if (role === 'manager' && covers(tree, viewer, row)) {
      return true;
    }
    return wallOf(tree, viewer) === wallOf(tree, row) || applies('share', viewer, row);
  };
}

/** Pure: the whole visibility rule. Units include archived ones; their records stay visible by the same rule. */
export function computeSight(
  units: readonly UnitRow[],
  links: readonly LinkRow[],
  user: SightUser,
): Sight {
  const everyUnit = units.map((unit) => unit.id);
  const base = { userId: user.userId, homeUnitId: user.homeUnitId };
  if (user.role === 'anonymous') {
    return { ...base, all: false, unitIds: [], manages: [] };
  }
  if (user.role === 'admin') {
    return { ...base, all: true, unitIds: everyUnit, manages: 'all' };
  }
  const tree: Tree = {
    parentOf: new Map(units.map((unit) => [unit.id, unit.parentId])),
    walled: new Set(units.filter((unit) => unit.segregated).map((unit) => unit.id)),
  };
  const visible = ruleFor(tree, links, user.role);
  const unitIds = everyUnit.filter((unit) => visible(user.homeUnitId, unit));
  const manages =
    user.role === 'manager' ? everyUnit.filter((unit) => covers(tree, user.homeUnitId, unit)) : [];
  return { ...base, all: unitIds.length === everyUnit.length, unitIds, manages };
}

/** System and import actors act for the credit union itself, not for a person's team. */
export function isSystemActor(actor: Actor): boolean {
  return actor.id.startsWith('system:') || actor.id.startsWith('import:');
}

/** The user's home unit; the root for someone with no row yet (a first sign-in, a test actor). */
export function homeUnitOf(db: DatabaseSync, userId: string): string {
  const row = db.prepare('SELECT unit_id FROM users WHERE id = ?').get(userId) as
    { unit_id: string | null } | undefined;
  return row?.unit_id ?? ROOT_UNIT_ID;
}

/** Three small queries: units, links and the viewer's home unit. System actors need none. */
export function loadSight(db: DatabaseSync, actor: Actor): Sight {
  if (isSystemActor(actor)) {
    return SYSTEM_SIGHT;
  }
  const units = db.prepare('SELECT id, parent_id AS parentId, segregated FROM units').all() as {
    id: string;
    parentId: string | null;
    segregated: number;
  }[];
  const links = db
    .prepare('SELECT unit_a_id AS unitAId, unit_b_id AS unitBId, effect FROM unit_links')
    .all() as LinkRow[];
  const rows = units.map((unit) => ({ ...unit, segregated: unit.segregated === 1 }));
  const homeUnitId = homeUnitOf(db, actor.id);
  return computeSight(rows, links, { userId: actor.id, role: actor.role, homeUnitId });
}

/** The sight attached to the actor when the request began, else one loaded now. */
export function sightOf(db: DatabaseSync, actor: Actor): Sight {
  return actor.sight ?? loadSight(db, actor);
}
