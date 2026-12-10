import type { DatabaseSync } from 'node:sqlite';
import { canSee, visibleSql } from '../auth/scope.ts';
import type { Sight } from '../auth/sight.ts';
import { sightOf } from '../auth/sight.ts';
import { activeChoices } from '../domain/choices.ts';
import { DEAL_FOLDER_SUBFOLDERS } from '../domain/vocab.ts';
import { FilesError } from '../microsoft/files.ts';
import type { DriveItem, FilesClient } from '../microsoft/files.ts';
import { viewerFiles } from '../microsoft/viewer.ts';
import type { RouteContext } from './router.ts';

export type FolderObject = 'deal' | 'company' | 'contact';

export type FolderLink = {
  id: string;
  object: FolderObject;
  record_id: string;
  drive_id: string;
  item_id: string;
  name: string;
  web_url: string;
  owner_user_id: string;
  version: number;
};

export type Crumb = { id: string | null; name: string };
export type ChecklistEntry = { label: string; done: boolean };

export type FilesState =
  | { kind: 'unlinked'; access: string; query: string; picks: DriveItem[] }
  | { kind: 'message'; link: FolderLink; text: string; reconnect: boolean }
  | {
      kind: 'listing';
      link: FolderLink;
      crumbs: Crumb[];
      current: DriveItem;
      items: DriveItem[];
      checklist: ChecklistEntry[] | null;
    };

const MAX_DEPTH = 12;

/**
 * The folder the viewer sees for a record. Each team links its own folder to a shared company or
 * contact, so several may be in sight; the viewer's own team's comes first, then the oldest.
 */
export function folderLink(
  db: DatabaseSync,
  sight: Sight,
  object: FolderObject,
  recordId: string,
): FolderLink | undefined {
  return db
    .prepare(
      `SELECT f.* FROM record_folders f
       WHERE f.object = ? AND f.record_id = ? AND ${visibleSql(sight, 'record_folders', 'f')}
       ORDER BY f.unit_id = ? DESC, f.created_at, f.id`,
    )
    .get(object, recordId, sight.homeUnitId) as FolderLink | undefined;
}

const RECORD_TABLES = { deal: 'deals', company: 'companies', contact: 'contacts' } as const;

/** True when the record exists and the viewer may see it (companies and contacts are shared). */
export function recordVisible(
  context: Pick<RouteContext, 'db' | 'actor'>,
  object: FolderObject,
  recordId: string,
): boolean {
  const { db, actor } = context;
  if (object === 'deal') {
    return canSee(db, sightOf(db, actor), 'deals', recordId);
  }
  return (
    db.prepare(`SELECT 1 FROM ${RECORD_TABLES[object]} WHERE id = ?`).get(recordId) !== undefined
  );
}

/** The folder of a record as the person making the request sees it. */
export function viewerFolder(
  context: Pick<RouteContext, 'db' | 'actor'>,
  object: FolderObject,
  recordId: string,
): FolderLink | undefined {
  return folderLink(context.db, sightOf(context.db, context.actor), object, recordId);
}

/**
 * A folder inside the linked one, with the path from the linked folder down to it; null when the
 * id is not inside it. The walk uses the viewer's own token, one parent at a time.
 */
export async function locate(
  client: FilesClient,
  link: Pick<FolderLink, 'drive_id' | 'item_id'>,
  folderId: string,
): Promise<{ current: DriveItem; trail: DriveItem[] } | null> {
  const trail: DriveItem[] = [];
  let cursor = await client.getItem(link.drive_id, folderId);
  for (let depth = 0; depth < MAX_DEPTH && cursor.isFolder; depth += 1) {
    trail.unshift(cursor);
    if (cursor.parentId === link.item_id) {
      return { current: cursor, trail: trail.slice() };
    }
    if (!cursor.parentId) {
      return null;
    }
    cursor = await client.getItem(link.drive_id, cursor.parentId);
  }
  return null;
}

/** True when the item sits somewhere inside the folder (checked one parent at a time). */
export async function insideFolder(
  client: FilesClient,
  root: Pick<FolderLink, 'drive_id' | 'item_id'>,
  item: DriveItem,
): Promise<boolean> {
  return (
    item.parentId === root.item_id ||
    (item.parentId !== null && (await locate(client, root, item.parentId)) !== null)
  );
}

export function sortItems(items: DriveItem[]): DriveItem[] {
  const order = (item: DriveItem) => (item.isFolder ? 0 : 1);
  return [...items].sort(
    (left, right) => order(left) - order(right) || left.name.localeCompare(right.name),
  );
}

/** One line per deal-folder subfolder, ticked when that subfolder holds at least one file. */
async function checklistFor(
  client: FilesClient,
  link: FolderLink,
  rootItems: DriveItem[],
): Promise<ChecklistEntry[]> {
  const entries: ChecklistEntry[] = [];
  for (const [, label] of activeChoices(DEAL_FOLDER_SUBFOLDERS)) {
    const folder = rootItems.find(
      (item) => item.isFolder && item.name.toLowerCase() === label.toLowerCase(),
    );
    let done = false;
    if (folder) {
      const inside = await client.listChildren(link.drive_id, folder.id, true).catch(() => []);
      done = inside.some((item) => !item.isFolder);
    }
    entries.push({ label, done });
  }
  return entries;
}

async function listing(
  client: FilesClient,
  link: FolderLink,
  folderId: string,
): Promise<FilesState> {
  const root = await client.getItem(link.drive_id, link.item_id);
  const found = folderId && folderId !== link.item_id ? await locate(client, link, folderId) : null;
  const current = found?.current ?? root;
  const crumbs: Crumb[] = [
    { id: null, name: root.name },
    ...(found?.trail ?? []).map((item) => ({ id: item.id, name: item.name })),
  ];
  const items = sortItems(await client.listChildren(link.drive_id, current.id));
  const rootItems = found ? await client.listChildren(link.drive_id, link.item_id, true) : items;
  const checklist = link.object === 'deal' ? await checklistFor(client, link, rootItems) : null;
  return { kind: 'listing', link, crumbs, current, items, checklist };
}

const MESSAGES: Record<string, string> = {
  'not-connected': 'Connect Outlook to see files',
  reconnect: 'Reconnect Outlook to turn on files',
  unavailable: 'OneDrive could not be reached. Try again in a minute.',
};

export const viewerMessage = (status: string): string => MESSAGES[status] ?? '';

const LIBRARY_MESSAGES: Record<string, string> = {
  ...MESSAGES,
  'not-connected': 'Connect Outlook to see the team library',
  reconnect: 'Reconnect Outlook to turn on the team library',
  unavailable: 'SharePoint could not be reached. Try again in a minute.',
};

export const libraryViewerMessage = (status: string): string => LIBRARY_MESSAGES[status] ?? '';

/**
 * What the Files panel shows for the person asking. Every OneDrive call uses that person's own
 * token, so Microsoft decides what they see; nothing is kept after the request.
 */
export async function loadFilesState(
  context: RouteContext,
  object: FolderObject,
  recordId: string,
): Promise<FilesState> {
  const { db, auth, actor, url } = context;
  const link = viewerFolder(context, object, recordId);
  const viewer = await viewerFiles(db, auth, actor);
  if (!link) {
    const query = (url.searchParams.get('findFolder') ?? '').trim();
    const picks = await findFolders(viewer, query);
    return { kind: 'unlinked', access: viewer.status, query, picks };
  }
  if (viewer.status !== 'ok') {
    const text = MESSAGES[viewer.status] ?? '';
    return { kind: 'message', link, text, reconnect: true };
  }
  try {
    return await listing(viewer.client, link, url.searchParams.get('folder') ?? '');
  } catch (error) {
    if (error instanceof FilesError) {
      return { kind: 'message', link, text: error.message, reconnect: false };
    }
    throw error;
  }
}

async function findFolders(
  viewer: Awaited<ReturnType<typeof viewerFiles>>,
  query: string,
): Promise<DriveItem[]> {
  if (viewer.status !== 'ok' || query === '') {
    return [];
  }
  return viewer.client.searchMyDrive(query).catch(() => []);
}
