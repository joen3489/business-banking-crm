import { z } from 'zod';
import { SIGHT_CHECKED } from '../auth/scope.ts';
import { AppError } from '../errors.ts';
import { insertActivity, linkAudit } from './activity-store.ts';
import { isMicrosoftUrl } from '../microsoft/trusted-urls.ts';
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
  const deal = db
    .prepare(`SELECT ${SIGHT_CHECKED} owner_id FROM deals WHERE id = ?`)
    .get(folder.record_id) as { owner_id: string | null } | undefined;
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
    .refine(isMicrosoftUrl, 'must be a Microsoft SharePoint or Graph address'),
});

/** Remembers the copy Microsoft started, replacing an earlier one that did not finish. */
export const recordFolderCopyStart = defineCommand({
  schema: startSchema,
  roles: WRITERS,
  handler: ({ db, actor, input, now }) => {
    requireHandOff(db, actor.id, input.id);
    const earlier = db
      .prepare(`SELECT ${SIGHT_CHECKED} * FROM folder_copies WHERE record_folder_id = ?`)
      .get(input.id) as Row | undefined;
    if (earlier) {
      db.prepare(`DELETE ${SIGHT_CHECKED} FROM folder_copies WHERE id = ?`).run(earlier.id);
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
    .refine(isMicrosoftUrl, 'must be a Microsoft SharePoint or Graph address'),
});

/** Points the deal at the copy in the new owner's OneDrive. The original is never touched. */
export const recordFolderCopyFinish = defineCommand({
  schema: finishSchema,
  roles: WRITERS,
  currentVersion: versionOf('record_folders'),
  handler: ({ db, actor, input, now }: HandlerContext<z.infer<typeof finishSchema>>) => {
    const before = requireHandOff(db, actor.id, input.id);
    const pending = db
      .prepare(
        `SELECT ${SIGHT_CHECKED} * FROM folder_copies WHERE record_folder_id = ? AND requested_by = ?`,
      )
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
    db.prepare(`DELETE ${SIGHT_CHECKED} FROM folder_copies WHERE id = ?`).run(pending.id);
    const after = requireRow<Row>(db, 'record_folders', input.id, 'Folder');
    return {
      ...outcome('record_folder', input.id, before, after),
      related: [removed(pending)],
    };
  },
});

type NewOwner = { id: string; display_name: string; email: string };
type SharedFolder = FolderRow & { name: string };

/**
 * The person a deal's folder can be shared with: the deal's current owner, when the folder sits in
 * someone else's OneDrive. Only that folder's holder (while active), a manager or an admin may.
 */
export function requireShareTarget(
  db: DatabaseSync,
  actor: { id: string; role: string },
  folderId: string,
): { folder: SharedFolder; newOwner: NewOwner } {
  const folder = requireRow<SharedFolder>(db, 'record_folders', folderId, 'Folder');
  const row = db
    .prepare(
      `SELECT ${SIGHT_CHECKED} u.id, u.display_name, u.email FROM deals d JOIN users u ON u.id = d.owner_id
       WHERE d.id = ? AND u.status = 'active'`,
    )
    .get(folder.record_id) as NewOwner | undefined;
  if (folder.object !== 'deal' || !row || row.id === folder.owner_user_id) {
    throw new AppError(409, "This folder is already in the deal owner's OneDrive");
  }
  const holder = db.prepare('SELECT status FROM users WHERE id = ?').get(actor.id) as
    { status: string } | undefined;
  const isHolder =
    actor.id === folder.owner_user_id && holder?.status === 'active' && actor.role !== 'analyst';
  if (!isHolder && actor.role !== 'manager' && actor.role !== 'admin') {
    throw new AppError(403, 'Only the folder holder, a manager or an admin can share this folder');
  }
  return { folder, newOwner: row };
}

/** Records that the folder was shared with the deal's owner, and says so on the deal's timeline. */
export const recordFolderShare = defineCommand({
  schema: z.strictObject({ id: idField }),
  roles: WRITERS,
  handler: ({ db, actor, input, now }) => {
    const { folder, newOwner } = requireShareTarget(db, actor, input.id);
    const earlier = db
      .prepare(
        `SELECT ${SIGHT_CHECKED} * FROM folder_shares WHERE record_folder_id = ? AND shared_with_user_id = ?`,
      )
      .get(folder.id, newOwner.id) as Row | undefined;
    if (earlier) {
      updateRow(db, 'folder_shares', earlier.id, now, { shared_by: actor.id });
    }
    const id =
      earlier?.id ??
      insertRow(db, 'folder_shares', now, {
        record_folder_id: folder.id,
        shared_with_user_id: newOwner.id,
        shared_by: actor.id,
      });
    const note = insertActivity(db, actor, now, {
      kind: 'note',
      subject: `Shared folder ${folder.name} with ${newOwner.display_name}`,
      linkSource: 'system',
      targets: { dealId: folder.record_id },
    });
    const activity = requireRow<Row>(db, 'activities', note, 'Activity');
    const after = requireRow<Row>(db, 'folder_shares', id, 'Folder share');
    return {
      ...outcome('folder_share', id, earlier ?? null, after),
      related: [
        { recordType: 'activity', recordId: note, before: null, after: activity },
        ...linkAudit(db, note),
      ],
    };
  },
});

export const folderCopyCommands = {
  'recordFolder.share': recordFolderShare,
  'recordFolder.copyStart': recordFolderCopyStart,
  'recordFolder.copyFinish': recordFolderCopyFinish,
};
