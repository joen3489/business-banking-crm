import { createReadStream, statSync } from 'node:fs';
import { runCommand } from '../commands/index.ts';
import { screenFileActivity } from '../commands/library.ts';
import { AppError } from '../errors.ts';
import { FilesError } from '../microsoft/files.ts';
import type { DriveItem, FilesClient } from '../microsoft/files.ts';
import { ensureFolderPath, safeName, uploadFile } from '../microsoft/files-write.ts';
import type { StoredPhoto } from '../cards/photo-store.ts';
import { viewerFolder } from './files-data.ts';
import { parentPath, plainly, requireClient } from './files-support.ts';
import type { RouteContext } from './router.ts';

/** Why a photo was not kept; each code has one fixed sentence on the contact page. */
export type PhotoFailure = 'name' | 'not-connected' | 'refused';
/** `kept`, or `failed:` and a reason code. The card itself is already saved either way. */
export type PhotoOutcome = 'kept' | `failed:${PhotoFailure}`;

function contactName(context: RouteContext, contactId: string): string {
  const row = context.db
    .prepare('SELECT display_name FROM contacts WHERE id = ?')
    .get(contactId) as { display_name: string } | undefined;
  return row?.display_name ?? 'contact';
}

/** The contact's linked folder, made and linked first when it does not exist yet. */
async function contactFolder(
  context: RouteContext,
  client: FilesClient,
  contactId: string,
  name: string,
): Promise<DriveItem> {
  const link = viewerFolder(context, 'contact', contactId);
  if (link) {
    return client.getItem(link.drive_id, link.item_id);
  }
  const folder = await plainly(async () => {
    const parent = await ensureFolderPath(client, parentPath());
    return client.createFolder(parent, safeName(name));
  });
  runCommand(context.db, context.actor, {
    command: 'recordFolder.create',
    idempotencyKey: crypto.randomUUID(),
    input: {
      object: 'contact',
      recordId: contactId,
      driveId: folder.driveId,
      itemId: folder.id,
      name: folder.name,
      webUrl: folder.webUrl,
      subfolders: [],
    },
  });
  return folder;
}

async function sendPhoto(
  context: RouteContext,
  client: FilesClient,
  photo: StoredPhoto,
  contactId: string,
  fileName: string,
) {
  const folder = await contactFolder(context, client, contactId, contactName(context, contactId));
  const size = statSync(photo.path).size;
  await plainly(() => uploadFile(client, folder, fileName, size, createReadStream(photo.path)));
}

/**
 * Puts the card photo in the contact's OneDrive folder and logs the file on the timeline. The name
 * is screened for account, routing and Social Security numbers before any Microsoft call.
 */
export async function keepCardPhoto(
  context: RouteContext,
  photo: StoredPhoto,
  contactId: string,
  today: string,
): Promise<PhotoOutcome> {
  const fileName = safeName(
    `Business card ${contactName(context, contactId)} ${today}.${photo.kind}`,
  );
  try {
    screenFileActivity({ object: 'contact', recordId: contactId, action: 'uploaded', fileName });
  } catch (error) {
    return failure(error, 'name');
  }
  let client: FilesClient;
  try {
    client = await requireClient(context);
  } catch (error) {
    return failure(error, 'not-connected');
  }
  try {
    await sendPhoto(context, client, photo, contactId, fileName);
    runCommand(context.db, context.actor, {
      command: 'fileActivity.log',
      idempotencyKey: crypto.randomUUID(),
      input: { object: 'contact', recordId: contactId, action: 'uploaded', fileName },
    });
    return 'kept';
  } catch (error) {
    return failure(error, 'refused');
  }
}

/** A refusal becomes its code; anything else is a bug and still surfaces. */
function failure(error: unknown, code: PhotoFailure): PhotoOutcome {
  if (error instanceof AppError || error instanceof FilesError) {
    return `failed:${code}`;
  }
  throw error;
}
