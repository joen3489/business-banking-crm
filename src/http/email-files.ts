import { FilesError } from '../microsoft/files.ts';
import type { DriveItem, FilesClient } from '../microsoft/files.ts';
import { viewerFiles } from '../microsoft/viewer.ts';
import type { ComposeContext } from './email-data.ts';
import type { FileChoice } from './email-state.ts';
import { viewerFolder, viewerMessage } from './files-data.ts';
import type { FolderLink } from './files-data.ts';
import type { RouteContext } from './router.ts';

const MAX_FILES = 60;
const MAX_SUBFOLDERS = 8;

export type FileChoices = { files: FileChoice[]; note: string };

function choice(item: DriveItem, folderName: string | null): FileChoice {
  const label = folderName ? `${folderName} / ${item.name}` : item.name;
  return { id: item.id, label, name: item.name, webUrl: item.webUrl };
}

/** Files in the linked folder and one level of subfolders, each with an https address. */
async function listFiles(client: FilesClient, link: FolderLink): Promise<FileChoice[]> {
  const top = await client.listChildren(link.drive_id, link.item_id);
  const found = top.filter((item) => !item.isFolder).map((item) => choice(item, null));
  for (const folder of top.filter((item) => item.isFolder).slice(0, MAX_SUBFOLDERS)) {
    const inside = await client.listChildren(link.drive_id, folder.id, true);
    found.push(...inside.filter((item) => !item.isFolder).map((item) => choice(item, folder.name)));
  }
  return found.filter((file) => file.webUrl.startsWith('https://')).slice(0, MAX_FILES);
}

/**
 * The files the banker may link in the email: those in the record's linked OneDrive folder, listed
 * with the banker's own token. With no folder, or no access, the list is empty and `note` says why.
 */
export async function composeFiles(
  context: RouteContext,
  compose: ComposeContext,
): Promise<FileChoices> {
  const link = viewerFolder(context, compose.object, compose.recordId);
  if (!link) {
    return { files: [], note: '' };
  }
  const viewer = await viewerFiles(context.db, context.auth, context.actor);
  if (viewer.status !== 'ok') {
    return { files: [], note: viewerMessage(viewer.status) };
  }
  try {
    return { files: await listFiles(viewer.client, link), note: '' };
  } catch (error) {
    if (error instanceof FilesError) {
      return { files: [], note: error.message };
    }
    throw error;
  }
}
