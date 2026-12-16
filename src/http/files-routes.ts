import { logError } from '../ops/log-error.ts';
import { SIGHT_CHECKED } from '../auth/scope.ts';
import { runCommand } from '../commands/index.ts';
import { screenFileActivity } from '../commands/library.ts';
import { activeChoices } from '../domain/choices.ts';
import { DEAL_FOLDER_SUBFOLDERS } from '../domain/vocab.ts';
import { AppError } from '../errors.ts';
import { filesEnabled } from '../mail/consent.ts';
import { FilesError } from '../microsoft/files.ts';
import type { DriveItem } from '../microsoft/files.ts';
import {
  MAX_UPLOAD_BYTES,
  dealFolderName,
  ensureFolderPath,
  safeName,
  uploadFile,
} from '../microsoft/files-write.ts';
import { insideFolder, loadFilesState, locate, recordVisible, viewerFolder } from './files-data.ts';
import {
  declaredFileSize,
  parentPath,
  plainly,
  readUploadFile,
  requireClient,
  requireEnabled,
} from './files-support.ts';
import type { FolderLink, FolderObject } from './files-data.ts';
import { handoffRoutes, handoffStrip } from './files-handoff.ts';
import { readForm, redirect } from './forms.ts';
import { libraryRoutes } from './library-routes.ts';
import { shareRoutes } from './share-routes.ts';
import { html } from './html.ts';
import { MultipartReader, boundaryOf } from './multipart.ts';
import { card } from './pages/layout-widgets.ts';
import { FILES_NOTICES, filesCard } from './pages/files-panel.ts';
import type { PanelExtras } from './pages/panels.ts';
import type { Route, RouteContext } from './router.ts';

const OBJECTS: { object: FolderObject; prefix: string; table: string }[] = [
  { object: 'deal', prefix: '/deals', table: 'deals' },
  { object: 'company', prefix: '/companies', table: 'companies' },
  { object: 'contact', prefix: '/contacts', table: 'contacts' },
];

/** The Files card for a record page; empty when files are off or the record is missing. */
export async function filesExtras(
  context: RouteContext,
  object: FolderObject,
  recordId: string,
): Promise<PanelExtras> {
  const { auth, actor, url } = context;
  if (!filesEnabled(auth) || !recordVisible(context, object, recordId)) {
    return {};
  }
  const notice = FILES_NOTICES[url.searchParams.get('files') ?? ''] ?? null;
  const where = { object, recordId };
  try {
    const handoff = await handoffFor(context, object, recordId);
    const state = await loadFilesState(context, object, recordId);
    return { files: filesCard(where, state, actor.role !== 'analyst', notice, handoff) };
  } catch (error) {
    if (!(error instanceof AppError)) {
      logError('Files request failed', error);
    }
    return { files: card('Files', html`<p>Files are not available right now.</p>`) };
  }
}

/** The hand-off strip, drawn (and a finished copy applied) before the folder is listed. */
async function handoffFor(context: RouteContext, object: FolderObject, recordId: string) {
  const link = object === 'deal' ? viewerFolder(context, object, recordId) : undefined;
  return link ? handoffStrip(context, link, recordId) : '';
}

function folderNameFor(context: RouteContext, object: FolderObject, id: string): string {
  const { db } = context;
  if (!recordVisible(context, object, id)) {
    throw new AppError(404, 'Record not found');
  }
  if (object !== 'deal') {
    const table = object === 'company' ? 'companies' : 'contacts';
    const column = object === 'company' ? 'legal_name' : 'display_name';
    const named = db.prepare(`SELECT ${column} AS label FROM ${table} WHERE id = ?`).get(id) as
      { label: string } | undefined;
    if (!named) {
      throw new AppError(404, 'Record not found');
    }
    return safeName(named.label);
  }
  const row = db
    .prepare(
      `SELECT ${SIGHT_CHECKED} c.legal_name AS company, d.name AS deal FROM deals d JOIN companies c ON c.id = d.company_id WHERE d.id = ?`,
    )
    .get(id) as { company: string; deal: string } | undefined;
  if (!row) {
    throw new AppError(404, 'Deal not found');
  }
  return dealFolderName(row.company, row.deal);
}

type Reference = { object: FolderObject; recordId: string; item: DriveItem };

function save(context: RouteContext, command: string, ref: Reference, extra: object, key: string) {
  const { item } = ref;
  runCommand(context.db, context.actor, {
    command,
    idempotencyKey: key,
    input: {
      object: ref.object,
      recordId: ref.recordId,
      driveId: item.driveId,
      itemId: item.id,
      name: item.name,
      webUrl: item.webUrl,
      ...extra,
    },
  });
}

async function linkRoute(context: RouteContext, object: FolderObject, prefix: string) {
  requireEnabled(context);
  const recordId = context.params.id ?? '';
  if (!recordVisible(context, object, recordId)) {
    throw new AppError(404, 'Record not found');
  }
  const form = await readForm(context);
  const client = await requireClient(context);
  const item = await plainly(() =>
    client.getItem(form.get('driveId') ?? '', form.get('itemId') ?? ''),
  );
  if (!item.isFolder) {
    throw new AppError(400, 'Choose a folder.');
  }
  save(
    context,
    'recordFolder.link',
    { object, recordId, item },
    {},
    form.get('idempotencyKey') ?? '',
  );
  return redirect(`${prefix}/${encodeURIComponent(recordId)}#files`);
}

async function createRoute(context: RouteContext, object: FolderObject, prefix: string) {
  requireEnabled(context);
  const recordId = context.params.id ?? '';
  const form = await readForm(context);
  const name = folderNameFor(context, object, recordId);
  const client = await requireClient(context);
  const labels =
    object === 'deal' ? activeChoices(DEAL_FOLDER_SUBFOLDERS).map(([, label]) => label) : [];
  const folder = await plainly(async () => {
    const parent = await ensureFolderPath(client, parentPath());
    const made = await client.createFolder(parent, name);
    for (const label of labels) {
      await client.createFolder(made, safeName(label));
    }
    return made;
  });
  const key = form.get('idempotencyKey') ?? '';
  save(
    context,
    'recordFolder.create',
    { object, recordId, item: folder },
    { subfolders: labels },
    key,
  );
  return redirect(`${prefix}/${encodeURIComponent(recordId)}#files`);
}

async function unlinkRoute(context: RouteContext, object: FolderObject, prefix: string) {
  requireEnabled(context);
  const recordId = context.params.id ?? '';
  const link = viewerFolder(context, object, recordId);
  if (!link) {
    throw new AppError(404, 'No folder is linked');
  }
  const form = await readForm(context);
  const version = Number(form.get('expectedVersion') ?? link.version);
  runCommand(context.db, context.actor, {
    command: 'recordFolder.unlink',
    idempotencyKey: form.get('idempotencyKey') ?? '',
    input: { id: link.id },
    expectedVersion: version,
  });
  return redirect(`${prefix}/${encodeURIComponent(recordId)}`);
}

/**
 * Sends the viewer to a fresh Graph download address for one file inside the linked folder. The
 * address is short-lived, so it is fetched with the viewer's own token on every click and never
 * stored or cached.
 */
async function downloadRoute(context: RouteContext, object: FolderObject) {
  requireEnabled(context);
  const recordId = context.params.id ?? '';
  const link = viewerFolder(context, object, recordId);
  const itemId = context.url.searchParams.get('item') ?? '';
  if (!link || !itemId) {
    throw new AppError(404, 'No such file');
  }
  const client = await requireClient(context);
  const address = await plainly(async () => {
    const item = await client.getItem(link.drive_id, itemId);
    if (item.isFolder || !(await insideFolder(client, link, item))) {
      throw new FilesError('no-access', 'No access in OneDrive');
    }
    return client.downloadUrl(link.drive_id, itemId);
  });
  if (!address) {
    throw new AppError(404, 'This file cannot be downloaded.');
  }
  return { status: 302, headers: { Location: address, 'Cache-Control': 'no-store' } };
}

type UploadOutcome = string;

async function uploadInto(
  context: RouteContext,
  link: FolderLink,
  folderId: string,
  upload: {
    fileName: string;
    size: number;
    body: AsyncIterable<Uint8Array>;
  },
): Promise<void> {
  const client = await requireClient(context);
  let target: DriveItem;
  if (folderId && folderId !== link.item_id) {
    const found = await locate(client, link, folderId);
    if (!found) {
      throw new FilesError('no-access', 'No access in OneDrive');
    }
    target = found.current;
  } else {
    target = await client.getItem(link.drive_id, link.item_id);
  }
  await uploadFile(client, target, upload.fileName, upload.size, upload.body);
}

function logUpload(context: RouteContext, link: FolderLink, fileName: string): void {
  runCommand(context.db, context.actor, {
    command: 'fileActivity.log',
    idempotencyKey: crypto.randomUUID(),
    input: { object: link.object, recordId: link.record_id, action: 'uploaded', fileName },
  });
}

async function runUpload(context: RouteContext, link: FolderLink): Promise<UploadOutcome> {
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
  const folderId = context.url.searchParams.get('folder') ?? '';
  const logged = { object: link.object, recordId: link.record_id, action: 'uploaded' as const };
  try {
    screenFileActivity({ ...logged, fileName: file.fileName });
  } catch (error) {
    if (error instanceof AppError && error.status === 400) {
      return 'sensitive-name';
    }
    throw error;
  }
  await uploadInto(context, link, folderId, { fileName: file.fileName, size, body: file.body });
  logUpload(context, link, file.fileName);
  return 'uploaded';
}

async function uploadRoute(context: RouteContext, object: FolderObject, prefix: string) {
  requireEnabled(context);
  const recordId = context.params.id ?? '';
  const link = viewerFolder(context, object, recordId);
  if (!link) {
    throw new AppError(404, 'No folder is linked');
  }
  let outcome: UploadOutcome;
  try {
    outcome = await runUpload(context, link);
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
  const folder = context.url.searchParams.get('folder');
  const back = `${prefix}/${encodeURIComponent(recordId)}`;
  const query = new URLSearchParams({ files: outcome });
  if (folder) {
    query.set('folder', folder);
  }
  return redirect(`${back}?${query.toString()}#files`);
}

const recordFileRoutes: Route[] = OBJECTS.flatMap(({ object, prefix }) => {
  const at = (verb: string) => `${prefix}/:id/files/${verb}`;
  return [
    {
      method: 'POST',
      pattern: at('link'),
      access: 'writer' as const,
      handler: (context: RouteContext) => linkRoute(context, object, prefix),
    },
    {
      method: 'POST',
      pattern: at('create'),
      access: 'writer' as const,
      handler: (context: RouteContext) => createRoute(context, object, prefix),
    },
    {
      method: 'POST',
      pattern: at('unlink'),
      access: 'writer' as const,
      handler: (context: RouteContext) => unlinkRoute(context, object, prefix),
    },
    {
      method: 'GET',
      pattern: at('download'),
      access: 'staff' as const,
      handler: (context: RouteContext) => downloadRoute(context, object),
    },
    {
      method: 'POST',
      pattern: at('upload'),
      access: 'writer' as const,
      raw: true as const,
      handler: (context: RouteContext) => uploadRoute(context, object, prefix),
    },
  ];
});

export const filesRoutes: Route[] = [
  ...recordFileRoutes,
  ...shareRoutes,
  ...handoffRoutes,
  ...libraryRoutes,
];
