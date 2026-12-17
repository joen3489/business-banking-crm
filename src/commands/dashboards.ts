import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { Actor } from '../auth/actor.ts';
import type { Sight } from '../auth/sight.ts';
import { MAX_TILES, TILE_DISPLAYS, shareableUnits } from '../domain/dashboards.ts';
import { AppError } from '../errors.ts';
import { loadSavedReport } from '../reports/builder-saved.ts';
import { defineCommand } from './gateway.ts';
import type { CommandRegistry } from './gateway.ts';
import {
  ALL_STAFF,
  idField,
  insertRow,
  reload,
  requireRow,
  updateRow,
  versionOf,
} from './shared.ts';
import type { Row } from './shared.ts';

const TABLE = 'dashboards';
const TILES = 'dashboard_tiles';

type DashboardRow = Row & { owner_id: string; archived_at: string | null };
type TileRow = Row & { dashboard_id: string; position: number };

const nameField = z.string().trim().min(1).max(80);
const sharedUnit = z.string().min(1).nullish().default(null);

/** The owner or an admin may change a dashboard; an archived one is gone for everyone. */
function ownDashboard(db: DatabaseSync, actor: Actor, id: string): DashboardRow {
  const row = db.prepare('SELECT * FROM dashboards WHERE id = ?').get(id) as
    DashboardRow | undefined;
  if (!row || row.archived_at !== null || (row.owner_id !== actor.id && actor.role !== 'admin')) {
    throw new AppError(404, 'Dashboard not found');
  }
  return row;
}

/** Sharing follows the saved-report rule: anyone may share, with the teams `shareableUnits` lists. */
function checkSharing(db: DatabaseSync, actor: Actor, sight: Sight, unitId: string | null): void {
  if (unitId === null) {
    return;
  }
  if (!shareableUnits(db, actor, sight).some((unit) => unit.id === unitId)) {
    throw new AppError(403, 'Share with your own team, a team above it, or a team you manage.');
  }
}

function ownTile(db: DatabaseSync, actor: Actor, id: string): TileRow {
  const tile = requireRow<TileRow>(db, TILES, id, 'Tile');
  ownDashboard(db, actor, tile.dashboard_id);
  return tile;
}

/** Positions 0, 1, 2… in the current order, after a tile left. */
function renumber(db: DatabaseSync, dashboardId: string, now: string): void {
  const rows = db
    .prepare(`SELECT id, position FROM ${TILES} WHERE dashboard_id = ? ORDER BY position, id`)
    .all(dashboardId) as { id: string; position: number }[];
  rows.forEach((row, index) => {
    if (row.position !== index) {
      updateRow(db, TILES, row.id, now, { position: index });
    }
  });
}

export const dashboardCreate = defineCommand({
  schema: z.strictObject({ name: nameField, sharedUnitId: sharedUnit }),
  roles: ALL_STAFF,
  handler: ({ db, actor, input, now, sight }) => {
    checkSharing(db, actor, sight, input.sharedUnitId);
    const id = insertRow(db, TABLE, now, {
      name: input.name,
      owner_id: actor.id,
      shared_unit_id: input.sharedUnitId,
    });
    return reload(db, TABLE, 'dashboard', id, null);
  },
});

export const dashboardRename = defineCommand({
  schema: z.strictObject({ id: idField, name: nameField }),
  roles: ALL_STAFF,
  currentVersion: versionOf(TABLE),
  handler: ({ db, actor, input, now }) => {
    const before = ownDashboard(db, actor, input.id);
    updateRow(db, TABLE, input.id, now, { name: input.name });
    return reload(db, TABLE, 'dashboard', input.id, before);
  },
});

export const dashboardShare = defineCommand({
  schema: z.strictObject({ id: idField, sharedUnitId: sharedUnit }),
  roles: ALL_STAFF,
  currentVersion: versionOf(TABLE),
  handler: ({ db, actor, input, now, sight }) => {
    const before = ownDashboard(db, actor, input.id);
    checkSharing(db, actor, sight, input.sharedUnitId);
    updateRow(db, TABLE, input.id, now, { shared_unit_id: input.sharedUnitId });
    return reload(db, TABLE, 'dashboard', input.id, before);
  },
});

export const dashboardArchive = defineCommand({
  schema: z.strictObject({ id: idField }),
  roles: ALL_STAFF,
  currentVersion: versionOf(TABLE),
  handler: ({ db, actor, input, now }) => {
    const before = ownDashboard(db, actor, input.id);
    updateRow(db, TABLE, input.id, now, { archived_at: now });
    return reload(db, TABLE, 'dashboard', input.id, before);
  },
});

/** A report joins the end; the owner must be able to open it, and a page holds twelve at most. */
export const dashboardAddTile = defineCommand({
  schema: z.strictObject({
    dashboardId: idField,
    savedReportId: idField,
    display: z.enum(TILE_DISPLAYS),
  }),
  roles: ALL_STAFF,
  handler: ({ db, actor, input, now }) => {
    ownDashboard(db, actor, input.dashboardId);
    loadSavedReport(db, actor, input.savedReportId);
    const { n: count } = db
      .prepare(`SELECT count(*) AS n FROM ${TILES} WHERE dashboard_id = ?`)
      .get(input.dashboardId) as { n: number };
    if (count >= MAX_TILES) {
      throw new AppError(409, `A dashboard holds ${MAX_TILES} reports at most.`);
    }
    const twin = db
      .prepare(
        `SELECT 1 FROM ${TILES} WHERE dashboard_id = ? AND saved_report_id = ? AND display = ?`,
      )
      .get(input.dashboardId, input.savedReportId, input.display);
    if (twin) {
      throw new AppError(409, 'That report is already on this dashboard, shown the same way.');
    }
    const id = insertRow(db, TILES, now, {
      dashboard_id: input.dashboardId,
      saved_report_id: input.savedReportId,
      position: count,
      display: input.display,
    });
    return reload(db, TILES, 'dashboard_tile', id, null);
  },
});

/** Swaps the tile with its neighbour before or after it. */
export const dashboardMoveTile = defineCommand({
  schema: z.strictObject({ id: idField, direction: z.enum(['up', 'down']) }),
  roles: ALL_STAFF,
  currentVersion: versionOf(TILES),
  handler: ({ db, actor, input, now }) => {
    const before = ownTile(db, actor, input.id);
    const target = before.position + (input.direction === 'up' ? -1 : 1);
    const neighbour = db
      .prepare(`SELECT * FROM ${TILES} WHERE dashboard_id = ? AND position = ?`)
      .get(before.dashboard_id, target) as TileRow | undefined;
    if (!neighbour) {
      throw new AppError(
        409,
        `This report is already ${input.direction === 'up' ? 'first' : 'last'}.`,
      );
    }
    updateRow(db, TILES, neighbour.id, now, { position: before.position });
    updateRow(db, TILES, input.id, now, { position: target });
    const { recordType, recordId, after } = reload(db, TILES, 'dashboard_tile', neighbour.id, null);
    const outcome = reload(db, TILES, 'dashboard_tile', input.id, before);
    return { ...outcome, related: [{ recordType, recordId, before: neighbour, after }] };
  },
});

export const dashboardRemoveTile = defineCommand({
  schema: z.strictObject({ id: idField }),
  roles: ALL_STAFF,
  currentVersion: versionOf(TILES),
  handler: ({ db, actor, input, now }) => {
    const before = ownTile(db, actor, input.id);
    db.prepare(`DELETE FROM ${TILES} WHERE id = ?`).run(input.id);
    renumber(db, before.dashboard_id, now);
    return {
      recordType: 'dashboard_tile',
      recordId: input.id,
      before,
      after: null,
      result: { id: input.id, version: before.version },
    };
  },
});

export const dashboardCommands: CommandRegistry = {
  'dashboard.create': dashboardCreate,
  'dashboard.rename': dashboardRename,
  'dashboard.share': dashboardShare,
  'dashboard.archive': dashboardArchive,
  'dashboard.addTile': dashboardAddTile,
  'dashboard.moveTile': dashboardMoveTile,
  'dashboard.removeTile': dashboardRemoveTile,
};
