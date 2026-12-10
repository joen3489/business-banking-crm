import { runCommand } from '../commands/index.ts';
import { AppError } from '../errors.ts';
import { FilesError } from '../microsoft/files.ts';
import type { FilesClient } from '../microsoft/files.ts';
import { MAX_UPLOAD_BYTES, uploadFile } from '../microsoft/files-write.ts';
import { resolveSharedFolder } from '../microsoft/files-share.ts';
import { pickerState, resolvePickedDrive } from './library-picker.ts';
import { insideFolder, locate } from './files-data.ts';
import {
  declaredFileSize,
  plainly,
  readUploadFile,
  requireLibraryClient,
  requireLibraryOn,
} from './files-support.ts';
import { libraryEnabled } from '../mail/consent.ts';
import { page, readForm, redirect } from './forms.ts';
import { layout } from './html.ts';
import { librarySettings, loadLibraryState } from './library-data.ts';
import type { LibrarySettings } from './library-data.ts';
import { MultipartReader, boundaryOf } from './multipart.ts';
import {
  LIBRARY_NOTICES,
  LIBRARY_PATH,
  libraryOffPage,
  libraryPage,
  librarySettingsPage,
} from './pages/library.ts';
import type { Route, RouteContext } from './router.ts';

function requireLibrary(context: RouteContext): LibrarySettings {
  requireLibraryOn(context);
  const library = librarySettings(context.db);
  if (!library) {
    throw new AppError(404, 'The team library has not been set up yet.');
  }
  return library;
}

async function browseRoute(context: RouteContext) {
  if (!libraryEnabled(context.auth)) {
    return page(layout('Team Library', libraryOffPage(context.actor.role === 'admin')));
  }
  const state = await loadLibraryState(context);
  const notice = LIBRARY_NOTICES[context.url.searchParams.get('files') ?? ''] ?? null;
  const access = {
    writable: context.actor.role !== 'analyst',
    admin: context.actor.role === 'admin',
  };
  return page(layout('Team Library', libraryPage(state, access, notice)));
}

/** Sends the viewer to a fresh download address for one file inside the library; never stored. */
async function downloadRoute(context: RouteContext) {
  const library = requireLibrary(context);
  const itemId = context.url.searchParams.get('item') ?? '';
  const client = await requireLibraryClient(context);
  try {
    const item = await client.getItem(library.drive_id, itemId);
    if (item.isFolder || !(await insideFolder(client, library, item))) {
      throw new FilesError('no-access', 'No access');
    }
    const address = await client.downloadUrl(library.drive_id, itemId);
    if (!address) {
      throw new FilesError('failed', 'This file cannot be downloaded.');
    }
    return { status: 302, headers: { Location: address, 'Cache-Control': 'no-store' } };
  } catch (error) {
    if (error instanceof FilesError) {
      const outcome = error.kind === 'no-access' ? 'no-access' : 'failed';
      return redirect(`${LIBRARY_PATH}?files=${outcome}`);
    }
    throw error;
  }
}

/** The library folder being viewed, which must sit inside the library's root. */
async function uploadTarget(context: RouteContext, client: FilesClient, library: LibrarySettings) {
  const folderId = context.url.searchParams.get('folder') ?? '';
  if (!folderId || folderId === library.item_id) {
    return client.getItem(library.drive_id, library.item_id);
  }
  const found = await locate(client, library, folderId);
  if (!found) {
    throw new FilesError('no-access', 'No access');
  }
  return found.current;
}

async function runUpload(context: RouteContext, library: LibrarySettings): Promise<string> {
  const boundary = boundaryOf(context.req.headers['content-type']);
  if (!boundary) {
    return 'no-file';
  }
  const reader = new MultipartReader(context.req, boundary);
  const file = await readUploadFile(context, reader);
  if (!file?.fileName) {
    return 'no-file';
  }
  const size = declaredFileSize(context, reader, file.bodyOffset);
  if (size > MAX_UPLOAD_BYTES) {
    throw new AppError(413, 'Files over 100 MB cannot be uploaded here.');
  }
  const client = await requireLibraryClient(context);
  const target = await uploadTarget(context, client, library);
  await uploadFile(client, target, file.fileName, size, file.body);
  return 'uploaded';
}

async function uploadRoute(context: RouteContext) {
  const library = requireLibrary(context);
  let outcome: string;
  try {
    outcome = await runUpload(context, library);
  } catch (error) {
    if (error instanceof FilesError) {
      outcome = error.kind;
    } else if (error instanceof AppError && error.status === 400) {
      outcome = 'failed';
    } else {
      throw error;
    }
  }
  context.req.resume();
  const query = new URLSearchParams({ files: outcome });
  const folder = context.url.searchParams.get('folder');
  if (folder) {
    query.set('folder', folder);
  }
  return redirect(`${LIBRARY_PATH}?${query.toString()}`);
}

async function settingsRoute(context: RouteContext) {
  if (!libraryEnabled(context.auth)) {
    return page(layout('Team Library settings', libraryOffPage(true)));
  }
  const notice = context.url.searchParams.get('saved') ? 'Library saved.' : null;
  const current = librarySettings(context.db);
  const picker = await pickerState(context);
  return page(layout('Team Library settings', librarySettingsPage(current, notice, picker)));
}

async function saveSettingsRoute(context: RouteContext) {
  requireLibraryOn(context);
  const form = await readForm(context);
  const client = await requireLibraryClient(context);
  const driveId = form.get('driveId') ?? '';
  const siteId = form.get('siteId') ?? '';
  const resolved = driveId
    ? await plainly(() => resolvePickedDrive(client, siteId, driveId))
    : await plainly(() => resolveSharedFolder(client, form.get('address') ?? ''));
  const current = librarySettings(context.db);
  runCommand(context.db, context.actor, {
    command: 'library.configure',
    idempotencyKey: form.get('idempotencyKey') ?? '',
    input: {
      siteId: resolved.siteId,
      driveId: resolved.item.driveId,
      itemId: resolved.item.id,
      name: resolved.item.name,
      webUrl: resolved.item.webUrl,
    },
    expectedVersion: current?.version,
  });
  return redirect('/admin/library?saved=1');
}

export const libraryRoutes: Route[] = [
  { method: 'GET', pattern: LIBRARY_PATH, access: 'staff', handler: browseRoute },
  { method: 'GET', pattern: `${LIBRARY_PATH}/download`, access: 'staff', handler: downloadRoute },
  {
    method: 'POST',
    pattern: `${LIBRARY_PATH}/upload`,
    access: 'writer',
    raw: true,
    handler: uploadRoute,
  },
  { method: 'GET', pattern: '/admin/library', access: 'admin', handler: settingsRoute },
  { method: 'POST', pattern: '/admin/library', access: 'admin', handler: saveSettingsRoute },
];
