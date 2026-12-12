import { z } from 'zod';
import { mayDownloadCsv } from '../domain/access-settings.ts';
import { AppError } from '../errors.ts';
import { defineCommand } from './gateway.ts';
import type { CommandRegistry } from './gateway.ts';
import { ADMIN_ONLY, ALL_STAFF, reload, requireRow, updateRow } from './shared.ts';
import type { Row } from './shared.ts';

export const accessSettingsUpdate = defineCommand({
  schema: z.strictObject({
    id: z.literal('main'),
    analystsReadAudit: z.boolean(),
    csvManager: z.boolean(),
    csvBanker: z.boolean(),
    csvAnalyst: z.boolean(),
    recordViewKeepDays: z.number().int().min(30).max(3650).nullish(),
  }),
  roles: ADMIN_ONLY,
  currentVersion: (db) =>
    (db.prepare("SELECT version FROM access_settings WHERE id = 'main'").get() as Row | undefined)
      ?.version,
  handler: ({ db, input, now }) => {
    const before = requireRow<Row & { record_view_keep_days: number }>(
      db,
      'access_settings',
      'main',
      'Access settings',
    );
    updateRow(db, 'access_settings', 'main', now, {
      analysts_read_audit: input.analystsReadAudit ? 1 : 0,
      csv_manager: input.csvManager ? 1 : 0,
      csv_banker: input.csvBanker ? 1 : 0,
      csv_analyst: input.csvAnalyst ? 1 : 0,
      record_view_keep_days: input.recordViewKeepDays ?? before.record_view_keep_days,
    });
    return reload(db, 'access_settings', 'access_settings', 'main', before);
  },
});

/**
 * One CSV download, recorded as an audit row: the route, its filters, how many rows left and who took
 * them. The route layer runs it after building the file, so a download is never unrecorded.
 */
export const exportCsv = defineCommand({
  schema: z.strictObject({
    route: z.string().trim().min(1).max(200),
    filters: z.string().max(1000),
    rowCount: z.number().int().min(0),
  }),
  roles: ALL_STAFF,
  internal: true,
  handler: ({ db, actor, input }) => {
    if (!mayDownloadCsv(db, actor.role)) {
      throw new AppError(403, 'Your role may not download CSV files');
    }
    return {
      recordType: 'export',
      recordId: input.route,
      before: null,
      after: { ...input, user: actor.name },
      result: { id: input.route, version: 1, rowCount: input.rowCount },
    };
  },
});

export const accessCommands: CommandRegistry = {
  'accessSettings.update': accessSettingsUpdate,
  'export.csv': exportCsv,
};
