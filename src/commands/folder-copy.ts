import { z } from 'zod';
import { AppError } from '../errors.ts';
import { defineCommand } from './gateway.ts';
import {
  WRITERS,
  idField,
  insertRow,
  outcome,
  requireRow,
  updateRow,
  versionOf,
} from './shared.ts';
import type { Row } from './shared.ts';
import type { HandlerContext } from './gateway.ts';
import type { DatabaseSync } from 'node:sqlite';

type FolderRow = Row & { object: string; record_id: string; owner_user_id: string };

/** The folder of a deal the actor owns whose folder sits in someone else's OneDrive. */
export function requireHandOff(db: DatabaseSync, actorId: string, folderId: string): FolderRow {
  const folder = requireRow<FolderRow>(db, 'record_folders', folderId, 'Folder');
  const deal = db.prepare('SELECT owner_id FROM deals WHERE id = ?').get(folder.record_id) as
    { owner_id: string | null } | undefined;
  if (folder.object !== 'deal' || deal?.owner_id !== actorId) {
    throw new AppError(403, "Only the deal's owner can copy its folder to their OneDrive");
  }
  if (folder.owner_user_id === actorId) {
    throw new AppError(409, 'This folder is already in your OneDrive');
  }
  return folder;
}

const startSchema = z.strictObject({
  id: idField,
  monitorUrl: z
    .string()
    .max(2000)
    .refine((url) => url.startsWith('https://'), 'must be an https address'),
});

/** Remembers the copy Microsoft started, replacing an earlier one that did not finish. */
export const recordFolderCopyStart = defineCommand({
  schema: startSchema,
  roles: WRITERS,
  handler: ({ db, actor, input, now }) => {
    requireHandOff(db, actor.id, input.id);
    const earlier = db
      .prepare('SELECT * FROM folder_copies WHERE record_folder_id = ?')
      .get(input.id) as Row | undefined;
    if (earlier) {
      db.prepare('DELETE FROM folder_copies WHERE id = ?').run(earlier.id);
    }
    const id = insertRow(db, 'folder_copies', now, {
      record_folder_id: input.id,
      monitor_url: input.monitorUrl,
      requested_by: actor.id,
    });
    const after = requireRow<Row>(db, 'folder_copies', id, 'Copy');
    return {
      ...outcome('folder_copy', id, null, after),
      related: earlier ? [removed(earlier)] : [],
    };
  },
});

function removed(row: Row) {
  return { recordType: 'folder_copy', recordId: row.id, before: row, after: null };
}

const finishSchema = z.strictObject({
  id: idField,
  driveId: z.string().min(1).max(300),
  itemId: z.string().min(1).max(300),
  name: z.string().trim().min(1).max(300),
  webUrl: z
    .string()
    .max(2000)
    .refine((url) => url.startsWith('https://'), 'must be an https address'),
});

/** Points the deal at the copy in the new owner's OneDrive. The original is never touched. */
export const recordFolderCopyFinish = defineCommand({
  schema: finishSchema,
  roles: WRITERS,
  currentVersion: versionOf('record_folders'),
  handler: ({ db, actor, input, now }: HandlerContext<z.infer<typeof finishSchema>>) => {
    const before = requireHandOff(db, actor.id, input.id);
    const pending = db
      .prepare('SELECT * FROM folder_copies WHERE record_folder_id = ? AND requested_by = ?')
      .get(input.id, actor.id) as Row | undefined;
    if (!pending) {
      throw new AppError(409, 'No folder copy is waiting for this deal');
    }
    updateRow(db, 'record_folders', input.id, now, {
      drive_id: input.driveId,
      item_id: input.itemId,
      name: input.name,
      web_url: input.webUrl,
      owner_user_id: actor.id,
    });
    db.prepare('DELETE FROM folder_copies WHERE id = ?').run(pending.id);
    const after = requireRow<Row>(db, 'record_folders', input.id, 'Folder');
    return {
      ...outcome('record_folder', input.id, before, after),
      related: [removed(pending)],
    };
  },
});

export const folderCopyCommands = {
  'recordFolder.copyStart': recordFolderCopyStart,
  'recordFolder.copyFinish': recordFolderCopyFinish,
};
