import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { Actor } from '../auth/actor.ts';
import { AppError } from '../errors.ts';
import { parseDefinition } from '../reports/builder-definition.ts';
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

type SavedReportRow = Row & { owner_id: string; archived_at: string | null };

const nameField = z.string().trim().min(1).max(120);

/** A definition is stored only after the allow-list accepted it. */
const definitionField = z.unknown().transform((raw, context) => {
  try {
    return parseDefinition(raw);
  } catch (error) {
    context.addIssue({ code: 'custom', message: (error as Error).message });
    return z.NEVER;
  }
});

function storedDefinition(definition: unknown): string {
  return JSON.stringify(definition);
}

/** The owner or an admin may change a report; an archived report is gone for everyone. */
function ownedReport(db: DatabaseSync, actor: Actor, id: string): SavedReportRow {
  const row = requireRow<SavedReportRow>(db, 'saved_reports', id, 'Saved report');
  if (row.archived_at !== null) {
    throw new AppError(404, 'Saved report not found');
  }
  if (row.owner_id !== actor.id && actor.role !== 'admin') {
    throw new AppError(403, 'Only the owner or an admin may change this report.');
  }
  return row;
}

export const reportSave = defineCommand({
  schema: z.strictObject({ name: nameField, shared: z.boolean(), definition: definitionField }),
  roles: ALL_STAFF,
  handler: ({ db, actor, input, now }) => {
    const id = insertRow(db, 'saved_reports', now, {
      name: input.name,
      owner_id: actor.id,
      shared: input.shared ? 1 : 0,
      definition: storedDefinition(input.definition),
    });
    return reload(db, 'saved_reports', 'saved_report', id, null);
  },
});

export const reportUpdate = defineCommand({
  schema: z.strictObject({
    id: idField,
    name: nameField,
    shared: z.boolean(),
    definition: definitionField,
  }),
  roles: ALL_STAFF,
  currentVersion: versionOf('saved_reports'),
  handler: ({ db, actor, input, now }) => {
    const before = ownedReport(db, actor, input.id);
    updateRow(db, 'saved_reports', input.id, now, {
      name: input.name,
      shared: input.shared ? 1 : 0,
      definition: storedDefinition(input.definition),
    });
    return reload(db, 'saved_reports', 'saved_report', input.id, before);
  },
});

export const reportArchive = defineCommand({
  schema: z.strictObject({ id: idField }),
  roles: ALL_STAFF,
  currentVersion: versionOf('saved_reports'),
  handler: ({ db, actor, input, now }) => {
    const before = ownedReport(db, actor, input.id);
    updateRow(db, 'saved_reports', input.id, now, { archived_at: now });
    return reload(db, 'saved_reports', 'saved_report', input.id, before);
  },
});

/** B10: this module's commands, spread into the registry in index.ts. */
export const reportCommands: CommandRegistry = {
  'report.save': reportSave,
  'report.update': reportUpdate,
  'report.archive': reportArchive,
};
