import type { DatabaseSync } from 'node:sqlite';
import { libraryEnabled } from '../mail/consent.ts';
import { FilesError } from '../microsoft/files.ts';
import type { DriveItem, FilesClient } from '../microsoft/files.ts';
import { viewerLibrary } from '../microsoft/viewer.ts';
import { libraryViewerMessage, locate, sortItems } from './files-data.ts';
import type { Crumb } from './files-data.ts';
import type { FileChoice } from './email-state.ts';
import type { RouteContext } from './router.ts';

export type LibrarySettings = {
  id: string;
  site_id: string;
  drive_id: string;
  item_id: string;
  name: string;
  web_url: string;
  version: number;
};

const ANALYST_MESSAGE =
  'Analysts cannot connect Outlook, so the library cannot be listed with your own access.';

export const LIBRARY_NO_ACCESS = "You don't have access to this folder in SharePoint";

export type LibraryState =
  | { kind: 'unconfigured' }
  | { kind: 'message'; library: LibrarySettings; text: string; reconnect: boolean }
  | {
      kind: 'listing';
      library: LibrarySettings;
      crumbs: Crumb[];
      current: DriveItem;
      items: DriveItem[];
    };

export function librarySettings(db: DatabaseSync): LibrarySettings | undefined {
  return db.prepare('SELECT * FROM library_settings').get() as LibrarySettings | undefined;
}

/** SharePoint's own refusal in words the banker can act on; never an id or Graph's text. */
export function libraryMessage(error: FilesError): string {
  return error.kind === 'no-access' ? LIBRARY_NO_ACCESS : error.message;
}

async function listing(
  client: FilesClient,
  library: LibrarySettings,
  folderId: string,
): Promise<LibraryState> {
  const root = await client.getItem(library.drive_id, library.item_id);
  const found =
    folderId && folderId !== library.item_id ? await locate(client, library, folderId) : null;
  const current = found?.current ?? root;
  const crumbs: Crumb[] = [
    { id: null, name: library.name },
    ...(found?.trail ?? []).map((item) => ({ id: item.id, name: item.name })),
  ];
  const items = sortItems(await client.listChildren(library.drive_id, current.id));
  return { kind: 'listing', library, crumbs, current, items };
}

/**
 * What the Library page shows for the person asking. Every SharePoint call uses that person's own
 * token, so SharePoint permissions decide; nothing is kept after the request.
 */
export async function loadLibraryState(context: RouteContext): Promise<LibraryState> {
  const library = librarySettings(context.db);
  if (!library) {
    return { kind: 'unconfigured' };
  }
  const viewer = await viewerLibrary(context.db, context.auth, context.actor);
  if (viewer.status !== 'ok' && context.actor.role === 'analyst') {
    return { kind: 'message', library, text: ANALYST_MESSAGE, reconnect: false };
  }
  if (viewer.status !== 'ok') {
    return { kind: 'message', library, text: libraryViewerMessage(viewer.status), reconnect: true };
  }
  try {
    return await listing(viewer.client, library, context.url.searchParams.get('folder') ?? '');
  } catch (error) {
    if (error instanceof FilesError) {
      return { kind: 'message', library, text: libraryMessage(error), reconnect: false };
    }
    throw error;
  }
}

/** The library files an email may link to, listed with the banker's own token. */
export async function composeLibrary(
  context: RouteContext,
): Promise<{ files: FileChoice[]; note: string }> {
  const library = librarySettings(context.db);
  if (!library || !libraryEnabled(context.auth)) {
    return { files: [], note: '' };
  }
  const viewer = await viewerLibrary(context.db, context.auth, context.actor);
  if (viewer.status !== 'ok') {
    return { files: [], note: libraryViewerMessage(viewer.status) };
  }
  try {
    return { files: await libraryChoices(viewer.client, library), note: '' };
  } catch (error) {
    if (error instanceof FilesError) {
      return { files: [], note: libraryMessage(error) };
    }
    throw error;
  }
}

/** Files in the library's top folder and one level of subfolders, for the email compose list. */
export async function libraryChoices(
  client: FilesClient,
  library: LibrarySettings,
): Promise<FileChoice[]> {
  const top = await client.listChildren(library.drive_id, library.item_id);
  const choices = top.filter((item) => !item.isFolder).map((item) => ({ item, folder: '' }));
  for (const folder of top.filter((item) => item.isFolder).slice(0, 8)) {
    const inside = await client.listChildren(library.drive_id, folder.id, true);
    choices.push(
      ...inside.filter((item) => !item.isFolder).map((item) => ({ item, folder: folder.name })),
    );
  }
  return choices
    .filter(({ item }) => item.webUrl.startsWith('https://'))
    .slice(0, 60)
    .map(({ item, folder }) => ({
      id: item.id,
      label: folder ? `${folder} / ${item.name}` : item.name,
      name: item.name,
      webUrl: item.webUrl,
    }));
}
