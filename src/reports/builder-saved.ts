import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { AppError } from '../errors.ts';
import { parseDefinition } from './builder-definition.ts';
import type { BuilderDefinition } from './builder-definition.ts';

export type SavedReport = {
  id: string;
  name: string;
  ownerId: string;
  ownerName: string;
  shared: boolean;
  version: number;
  definition: BuilderDefinition;
};

type SavedRow = {
  id: string;
  name: string;
  owner_id: string;
  owner_name: string;
  shared: number;
  version: number;
  definition: string;
};

const SELECT_SAVED = `SELECT r.id, r.name, r.owner_id, u.display_name AS owner_name, r.shared,
  r.version, r.definition FROM saved_reports r JOIN users u ON u.id = r.owner_id
  WHERE r.archived_at IS NULL`;

function visibleTo(actor: Actor, row: Pick<SavedRow, 'shared' | 'owner_id'>): boolean {
  return row.shared === 1 || row.owner_id === actor.id || actor.role === 'admin';
}

function toSaved(row: SavedRow): SavedReport {
  return {
    id: row.id,
    name: row.name,
    ownerId: row.owner_id,
    ownerName: row.owner_name,
    shared: row.shared === 1,
    version: row.version,
    definition: parseDefinition(JSON.parse(row.definition)),
  };
}

/** Reports the actor may open: their own, every shared one, and for admins all of them. */
export function listSavedReports(db: DatabaseSync, actor: Actor): SavedReport[] {
  const rows = db
    .prepare(`${SELECT_SAVED} ORDER BY r.name COLLATE NOCASE, r.id`)
    .all() as SavedRow[];
  return rows.filter((row) => visibleTo(actor, row)).map(toSaved);
}

/** A saved report the actor may open; a private one of someone else reads as not found. */
export function loadSavedReport(db: DatabaseSync, actor: Actor, id: string): SavedReport {
  const row = db.prepare(`${SELECT_SAVED} AND r.id = ?`).get(id) as SavedRow | undefined;
  if (!row || !visibleTo(actor, row)) {
    throw new AppError(404, 'Saved report not found');
  }
  return toSaved(row);
}

export function mayChange(actor: Actor, report: SavedReport): boolean {
  return report.ownerId === actor.id || actor.role === 'admin';
}
