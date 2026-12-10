import { z } from 'zod';
import { SIGHT_CHECKED, visibleSql } from '../auth/scope.ts';
import { folderCopyCommands } from './folder-copy.ts';
import { defineCommand } from './gateway.ts';
import { libraryCommands } from './library.ts';
import type { HandlerContext } from './gateway.ts';
import { WRITERS, idField, insertRow, outcome, refuseIf, requireRow, versionOf } from './shared.ts';
import type { Row } from './shared.ts';

const TABLES = { deal: 'deals', company: 'companies', contact: 'contacts' } as const;

const folderFields = {
  object: z.enum(['deal', 'company', 'contact']),
  recordId: idField,
  driveId: z.string().min(1).max(300),
  itemId: z.string().min(1).max(300),
  name: z.string().trim().min(1).max(300),
  webUrl: z
    .string()
    .max(2000)
    .refine((url) => url.startsWith('https://'), 'must be an https address'),
};

const linkSchema = z.strictObject(folderFields);
const createSchema = z.strictObject({
  ...folderFields,
  subfolders: z.array(z.string().min(1).max(200)).max(20).default([]),
});

type LinkInput = z.infer<typeof linkSchema>;

/** Stores the reference to a folder; the file details stay in OneDrive. */
function store({ db, actor, input, now, sight }: HandlerContext<LinkInput>) {
  requireRow(db, TABLES[input.object], input.recordId, input.object);
  // A record has one folder per team: another team's folder, out of this actor's sight, does not count.
  refuseIf(
    db,
    `SELECT 1 FROM record_folders f
     WHERE f.object = ? AND f.record_id = ? AND ${visibleSql(sight, 'record_folders', 'f')}`,
    [input.object, input.recordId],
    409,
    'This record already has a folder. Unlink it first.',
  );
  const id = insertRow(db, 'record_folders', now, {
    object: input.object,
    record_id: input.recordId,
    drive_id: input.driveId,
    item_id: input.itemId,
    name: input.name,
    web_url: input.webUrl,
    owner_user_id: actor.id,
    linked_by: actor.id,
  });
  return { id, after: requireRow<Row>(db, 'record_folders', id, 'Folder') };
}

/** Links a folder that already exists in the banker's OneDrive. */
export const recordFolderLink = defineCommand({
  schema: linkSchema,
  roles: WRITERS,
  handler: (context) => {
    const { id, after } = store(context);
    return outcome('record_folder', id, null, after);
  },
});

/** Records a folder the CRM just made in the banker's OneDrive, with the subfolders it made. */
export const recordFolderCreate = defineCommand({
  schema: createSchema,
  roles: WRITERS,
  handler: (context) => {
    const { id, after } = store(context);
    const made = { ...after, subfolders: context.input.subfolders };
    return { ...outcome('record_folder', id, null, after), after: made };
  },
});

/** Forgets the link. The folder and its files stay where they are in OneDrive. */
export const recordFolderUnlink = defineCommand({
  schema: z.strictObject({ id: idField }),
  roles: WRITERS,
  currentVersion: versionOf('record_folders'),
  handler: ({ db, input }) => {
    const before = requireRow<Row>(db, 'record_folders', input.id, 'Folder');
    db.prepare(`DELETE ${SIGHT_CHECKED} FROM record_folders WHERE id = ?`).run(input.id);
    return outcome('record_folder', input.id, before, null);
  },
});

export const recordFolderCommands = {
  'recordFolder.link': recordFolderLink,
  'recordFolder.create': recordFolderCreate,
  'recordFolder.unlink': recordFolderUnlink,
  ...folderCopyCommands,
  ...libraryCommands,
};
