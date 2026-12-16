import type { DatabaseSync } from 'node:sqlite';
import type { Role } from '../auth/actor.ts';
import { computeSight, unitVisible } from '../auth/sight.ts';
import type { LinkRow, UnitRow } from '../auth/sight.ts';

/** Someone active who has not signed in for this long is flagged on the access review. */
export const INACTIVE_DAYS = 90;

export type ReviewedPerson = {
  id: string;
  name: string;
  email: string;
  role: Role;
  team: string;
  status: string;
  /** Walled teams this person sees into from outside, by name; every team for an admin. */
  walls: string[];
  lastSignInAt: string | null;
  createdAt: string;
  inactive: boolean;
};

export type LastReview = { at: string; reviewedBy: string; note: string | null };

type Stored = {
  id: string;
  display_name: string;
  email: string;
  role: Role;
  unit_id: string;
  team: string;
  status: string;
  last_sign_in_at: string | null;
  created_at: string;
};

type UnitNamed = UnitRow & { name: string };

function loadTree(db: DatabaseSync): { units: UnitNamed[]; links: LinkRow[] } {
  const units = (
    db.prepare('SELECT id, parent_id AS parentId, segregated, name FROM units').all() as {
      id: string;
      parentId: string | null;
      segregated: number;
      name: string;
    }[]
  ).map((unit) => ({ ...unit, segregated: unit.segregated === 1 }));
  const links = db
    .prepare('SELECT unit_a_id AS unitAId, unit_b_id AS unitBId, effect FROM unit_links')
    .all() as LinkRow[];
  return { units, links };
}

/** True when `ancestor` is the unit itself or above it. */
function covers(units: UnitNamed[], ancestor: string, unitId: string): boolean {
  const parentOf = new Map(units.map((unit) => [unit.id, unit.parentId]));
  for (let at: string | null | undefined = unitId; at; at = parentOf.get(at)) {
    if (at === ancestor) {
      return true;
    }
  }
  return false;
}

/** The walled teams this person's sight reaches that do not hold their own home team. */
function wallsSeen(tree: { units: UnitNamed[]; links: LinkRow[] }, person: Stored): string[] {
  const sight = computeSight(tree.units, tree.links, {
    userId: person.id,
    role: person.role,
    homeUnitId: person.unit_id,
  });
  return tree.units
    .filter((unit) => unit.segregated && unitVisible(sight, unit.id))
    .filter((unit) => !covers(tree.units, unit.id, person.unit_id))
    .map((unit) => unit.name)
    .sort((left, right) => left.localeCompare(right));
}

function isInactive(person: Stored, cutoff: string): boolean {
  if (person.status !== 'active') {
    return false;
  }
  return (person.last_sign_in_at ?? person.created_at) < cutoff;
}

/** Every user, active or not, with what the access review shows about them. */
export function accessReviewPeople(db: DatabaseSync, now: string): ReviewedPerson[] {
  const rows = db
    .prepare(
      `SELECT u.id, u.display_name, u.email, u.role, u.unit_id, t.name AS team, u.status,
              u.last_sign_in_at, u.created_at
       FROM users u JOIN units t ON t.id = u.unit_id
       ORDER BY u.display_name COLLATE NOCASE, u.id`,
    )
    .all() as Stored[];
  const tree = loadTree(db);
  const cutoff = new Date(Date.parse(now) - INACTIVE_DAYS * 86_400_000).toISOString();
  return rows.map((person) => ({
    id: person.id,
    name: person.display_name,
    email: person.email,
    role: person.role,
    team: person.team,
    status: person.status,
    walls: person.role === 'admin' ? ['Every team'] : wallsSeen(tree, person),
    lastSignInAt: person.last_sign_in_at,
    createdAt: person.created_at,
    inactive: isInactive(person, cutoff),
  }));
}

/** The newest "Mark reviewed" in the audit log, or null before the first. */
export function lastAccessReview(db: DatabaseSync): LastReview | null {
  const row = db
    .prepare(
      `SELECT at, after_json FROM audit_log WHERE command = 'accessReview.mark'
       ORDER BY id DESC LIMIT 1`,
    )
    .get() as { at: string; after_json: string } | undefined;
  if (!row) {
    return null;
  }
  const after = JSON.parse(row.after_json) as { reviewedBy: string; note: string | null };
  return { at: row.at, reviewedBy: after.reviewedBy, note: after.note };
}
