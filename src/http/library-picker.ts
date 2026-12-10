import { FilesError } from '../microsoft/files.ts';
import type { FilesClient } from '../microsoft/files.ts';
import { listSiteDrives, searchSites, siteName } from '../microsoft/sites.ts';
import type { SharedFolder } from '../microsoft/files-share.ts';
import { libraryViewerMessage } from './files-data.ts';
import { AppError } from '../errors.ts';
import { viewerLibrary } from '../microsoft/viewer.ts';
import type { PickerState } from './pages/library-picker.ts';
import type { RouteContext } from './router.ts';

const EMPTY: PickerState = { query: '', sites: null, site: null, drives: null, message: null };

/** The picker's state from the query string: a search, and optionally one chosen site. */
export async function pickerState(context: RouteContext): Promise<PickerState> {
  const query = (context.url.searchParams.get('q') ?? '').trim().slice(0, 100);
  if (!query) {
    return EMPTY;
  }
  const viewer = await viewerLibrary(context.db, context.auth, context.actor);
  if (viewer.status !== 'ok') {
    return { ...EMPTY, query, message: libraryViewerMessage(viewer.status) };
  }
  try {
    const sites = await searchSites(viewer.client, query);
    const chosen = sites.find((site) => site.id === context.url.searchParams.get('site'));
    const drives = chosen ? await listSiteDrives(viewer.client, chosen.id) : null;
    return { query, sites, site: chosen ?? null, drives, message: null };
  } catch (error) {
    if (error instanceof FilesError) {
      return { ...EMPTY, query, message: error.message };
    }
    throw error;
  }
}

/** A library picked from the list: the drive must belong to the site, and its root is the library. */
export async function resolvePickedDrive(
  client: FilesClient,
  siteId: string,
  driveId: string,
): Promise<SharedFolder> {
  const drives = await listSiteDrives(client, siteId);
  const drive = drives.find((candidate) => candidate.id === driveId);
  if (!drive) {
    throw new AppError(400, 'That library is not in the site you chose.');
  }
  const root = await client.getItem(driveId, 'root');
  const site = await siteName(client, siteId);
  const name = `${site} - ${drive.name}`;
  return { item: { ...root, name, webUrl: drive.webUrl || root.webUrl }, siteId };
}
