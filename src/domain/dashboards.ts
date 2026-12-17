import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import type { Sight } from '../auth/sight.ts';
import { AppError } from '../errors.ts';

/**
 * Dashboards: a page of up to twelve saved reports. A dashboard belongs to its owner, and a shared
 * one is seen by everyone in the team it is shared with and in every team below it. Sharing follows
 * the saved-report rule, where every staff role may share: anyone may share with their own team or
 * a team above it (the top team "All teams" is everyone), and managers and admins also with the
 * teams they manage. Seeing a dashboard grants nothing: each tile runs its report with the viewer's
 * own sight, and a report the viewer may not open is a gap.
 */
export const MAX_TILES = 12;
export const TILE_DISPLAYS = ['number', 'bars', 'table'] as const;
export type TileDisplay = (typeof TILE_DISPLAYS)[number];

export type Dashboard = {
  id: string;
  name: string;
  owner_id: string;
  owner_name: string;
  shared_unit_id: string | null;
  shared_unit_name: string | null;
  version: number;
};

export type Tile = {
  id: string;
  saved_report_id: string;
  position: number;
  display: TileDisplay;
  version: number;
};

/** The user's home team and every team above it, nearest first. */
const UP_SQL = `WITH RECURSIVE up(id) AS (
  SELECT unit_id FROM users WHERE id = ?
  UNION SELECT u.parent_id FROM units u JOIN up ON u.id = up.id WHERE u.parent_id IS NOT NULL)`;

const SELECT_DASHBOARD = `SELECT b.id, b.name, b.owner_id, o.display_name AS owner_name,
  b.shared_unit_id, s.name AS shared_unit_name, b.version
  FROM dashboards b JOIN users o ON o.id = b.owner_id LEFT JOIN units s ON s.id = b.shared_unit_id
  WHERE b.archived_at IS NULL`;

/** The teams a person may share a dashboard with, by name. */
export function shareableUnits(
  db: DatabaseSync,
  actor: Actor,
  sight: Sight,
): { id: string; name: string }[] {
  const above = new Set(
    (db.prepare(`${UP_SQL} SELECT id FROM up`).all(actor.id) as { id: string }[]).map(
      (row) => row.id,
    ),
  );
  const managed = (unitId: string) =>
    (actor.role === 'admin' || actor.role === 'manager') &&
    (sight.manages === 'all' || sight.manages.includes(unitId));
  const units = db
    .prepare('SELECT id, name FROM units WHERE archived_at IS NULL ORDER BY name COLLATE NOCASE')
    .all() as { id: string; name: string }[];
  return units.filter((unit) => above.has(unit.id) || managed(unit.id));
}

/** The dashboards a person sees: their own, those shared with their team or above, all for admins. */
export function listDashboards(db: DatabaseSync, actor: Actor): Dashboard[] {
  const everyone = actor.role === 'admin';
  return db
    .prepare(
      `${UP_SQL} ${SELECT_DASHBOARD}
         AND (? = 1 OR b.owner_id = ? OR b.shared_unit_id IN (SELECT id FROM up))
       ORDER BY b.owner_id <> ?, lower(b.name), b.id`,
    )
    .all(actor.id, everyone ? 1 : 0, actor.id, actor.id) as Dashboard[];
}

/** One dashboard the person sees; any other id reads as not found. */
export function loadDashboard(db: DatabaseSync, actor: Actor, id: string): Dashboard {
  const found = listDashboards(db, actor).find((dashboard) => dashboard.id === id);
  if (!found) {
    throw new AppError(404, 'Dashboard not found');
  }
  return found;
}

export function tilesOf(db: DatabaseSync, dashboardId: string): Tile[] {
  return db
    .prepare(
      `SELECT id, saved_report_id, position, display, version FROM dashboard_tiles
       WHERE dashboard_id = ? ORDER BY position, id`,
    )
    .all(dashboardId) as Tile[];
}

/** The owner and admins change a dashboard; everyone it is shared with only reads it. */
export function mayChangeDashboard(actor: Actor, dashboard: { owner_id: string }): boolean {
  return dashboard.owner_id === actor.id || actor.role === 'admin';
}
