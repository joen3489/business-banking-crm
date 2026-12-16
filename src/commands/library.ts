import { screenInput } from './screen.ts';
import { z } from 'zod';
import { defineCommand } from './gateway.ts';
import { graphIdField, microsoftWebUrl } from './graph-fields.ts';
import { linkAudit, insertActivity } from './activity-store.ts';
import {
  ADMIN_ONLY,
  WRITERS,
  idField,
  insertRow,
  outcome,
  reload,
  requireRow,
  updateRow,
} from './shared.ts';
import type { Row } from './shared.ts';

const configureSchema = z.strictObject({
  siteId: z
    .string()
    .max(300)
    .regex(/^[\w!.:,@-]*$/, 'must be a Microsoft Graph id')
    .default(''),
  driveId: graphIdField,
  itemId: graphIdField,
  name: z.string().trim().min(1).max(300),
  webUrl: microsoftWebUrl,
});

/** Sets, or replaces, the team's shared library. The first save creates the one row. */
export const libraryConfigure = defineCommand({
  schema: configureSchema,
  roles: ADMIN_ONLY,
  currentVersion: (db) =>
    (db.prepare('SELECT version FROM library_settings').get() as { version: number } | undefined)
      ?.version,
  createsWhenMissing: true,
  handler: ({ db, actor, input, now }) => {
    const values = {
      site_id: input.siteId,
      drive_id: input.driveId,
      item_id: input.itemId,
      name: input.name,
      web_url: input.webUrl,
    };
    const before = db.prepare('SELECT * FROM library_settings').get() as Row | undefined;
    if (!before) {
      const id = insertRow(db, 'library_settings', now, { ...values, configured_by: actor.id });
      return reload(db, 'library_settings', 'library_settings', id, null);
    }
    updateRow(db, 'library_settings', before.id, now, { ...values, configured_by: actor.id });
    return reload(db, 'library_settings', 'library_settings', before.id, before);
  },
});

const TARGET_KEYS = { deal: 'dealId', company: 'companyId', contact: 'contactId' } as const;
const TABLES = { deal: 'deals', company: 'companies', contact: 'contacts' } as const;

const activitySchema = z.strictObject({
  object: z.enum(['deal', 'company', 'contact']),
  recordId: idField,
  action: z.enum(['uploaded', 'shared']),
  fileName: z.string().trim().min(1).max(200),
  people: z.string().trim().max(500).default(''),
});

/** The words on the timeline for a file event. */
function subjectFor(input: z.infer<typeof activitySchema>): string {
  if (input.action === 'uploaded') {
    return `Uploaded ${input.fileName}`;
  }
  return `Shared ${input.fileName} with ${input.people || 'people in the credit union'}`;
}

/**
 * A timeline note for a file the CRM uploaded or shared. It stores the file's name only. Only the
 * upload and share routes run it, after Microsoft took the file; the JSON command API refuses it.
 */
export const fileActivityLog = defineCommand({
  schema: activitySchema,
  roles: WRITERS,
  internal: true,
  handler: ({ db, actor, input, now }) => {
    requireRow<Row>(db, TABLES[input.object], input.recordId, input.object);
    const id = insertActivity(db, actor, now, {
      kind: 'note',
      subject: subjectFor(input),
      linkSource: 'system',
      targets: { [TARGET_KEYS[input.object]]: input.recordId },
    });
    const after = requireRow<Row>(db, 'activities', id, 'Activity');
    return {
      ...outcome('activity', id, null, after),
      related: linkAudit(db, id),
    };
  },
});

/**
 * Runs the sensitive-number screen of `fileActivity.log` on its input, so a route can refuse a file
 * name before any Microsoft call: either the file is shared or uploaded and logged, or neither.
 */
export function screenFileActivity(input: {
  object: string;
  recordId: string;
  action: 'uploaded' | 'shared';
  fileName: string;
  people?: string;
}): void {
  screenInput('fileActivity.log', input);
}

export const libraryCommands = {
  'library.configure': libraryConfigure,
  'fileActivity.log': fileActivityLog,
};
