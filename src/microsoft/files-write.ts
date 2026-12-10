import { FilesError, itemUrl } from './files.ts';
import type { DriveItem, FilesClient } from './files.ts';

export const SMALL_UPLOAD_LIMIT = 4_000_000;
export const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;
/** A multiple of 320 KiB, as Microsoft requires. */
export const CHUNK_BYTES = 5 * 1024 * 1024;
const UPLOAD_TIMEOUT_MS = 120_000;
const MAX_NAME = 200;
export const TOO_LARGE_MESSAGE =
  'Files over 100 MB cannot be uploaded here. Add them in OneDrive directly.';

// eslint-disable-next-line no-control-regex
const FORBIDDEN = /["*:<>?/\\|\u0000-\u001f]/g;

/** A name OneDrive accepts: forbidden characters become spaces; empty names are refused. */
export function safeName(raw: string): string {
  const name = raw.replaceAll(FORBIDDEN, ' ').replaceAll(/\s+/g, ' ').trim().replace(/\.+$/, '');
  if (!name || name === '..') {
    throw new FilesError('bad-name', 'Give the file or folder a name.');
  }
  return name.slice(0, MAX_NAME).trim();
}

/**
 * The folder a deal gets: "<Company> - <Deal name>". A deal name that already starts with the
 * company name is not given the company a second time.
 */
export function dealFolderName(company: string, deal: string): string {
  const repeated = deal.toLowerCase().startsWith(company.toLowerCase());
  const rest = repeated ? deal.slice(company.length).replace(/^[\s\-–:]+/, '') : deal;
  return safeName(rest === '' ? company : `${company} - ${rest}`);
}

/** Each folder of a path under the drive root, created when missing. Returns the last. */
export async function ensureFolderPath(client: FilesClient, path: string): Promise<DriveItem> {
  let current = await client.myRoot();
  for (const part of path.split('/').filter((piece) => piece.trim() !== '')) {
    current = await client.createFolder(current, safeName(part));
  }
  return current;
}

function failed(): FilesError {
  return new FilesError('failed', 'OneDrive did not accept the upload.');
}

async function collect(chunks: AsyncIterable<Uint8Array>, size: number): Promise<Buffer> {
  const parts: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of chunks) {
    total += chunk.length;
    if (total > size) {
      break;
    }
    parts.push(chunk);
  }
  if (total !== size) {
    throw failed();
  }
  return Buffer.concat(parts);
}

async function putSmall(client: FilesClient, target: string, body: Buffer): Promise<void> {
  const url = `${target}:/content?@microsoft.graph.conflictBehavior=rename`;
  const response = await client.send(url, { method: 'PUT', body: new Uint8Array(body) });
  if (!response.ok) {
    throw response.status === 429 || response.status === 503
      ? new FilesError('busy', 'OneDrive is busy. Try again in a minute.')
      : failed();
  }
}

/** Yields pieces of exactly `CHUNK_BYTES` (the last one shorter), holding one piece at a time. */
async function* regroup(chunks: AsyncIterable<Uint8Array>): AsyncGenerator<Buffer> {
  let held: Buffer = Buffer.alloc(0);
  for await (const chunk of chunks) {
    held = Buffer.concat([held, chunk]);
    while (held.length >= CHUNK_BYTES) {
      yield held.subarray(0, CHUNK_BYTES);
      held = held.subarray(CHUNK_BYTES);
    }
  }
  if (held.length > 0) {
    yield held;
  }
}

async function openSession(client: FilesClient, target: string, name: string): Promise<string> {
  const body = JSON.stringify({ item: { '@microsoft.graph.conflictBehavior': 'rename', name } });
  const response = await client.send(`${target}:/createUploadSession`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
  });
  const uploadUrl = response.ok
    ? (((await response.json()) as { uploadUrl?: unknown }).uploadUrl ?? '')
    : '';
  if (typeof uploadUrl !== 'string' || !uploadUrl.startsWith('https://')) {
    throw failed();
  }
  return uploadUrl;
}

async function putChunks(
  client: FilesClient,
  uploadUrl: string,
  size: number,
  chunks: AsyncIterable<Uint8Array>,
): Promise<void> {
  let offset = 0;
  for await (const piece of regroup(chunks)) {
    const end = offset + piece.length - 1;
    const response = await client.send(
      uploadUrl,
      {
        method: 'PUT',
        headers: { 'Content-Range': `bytes ${offset}-${end}/${size}` },
        body: new Uint8Array(piece),
        signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
      },
      false,
    );
    if (!response.ok) {
      throw failed();
    }
    offset = end + 1;
  }
  if (offset !== size) {
    throw failed();
  }
}

async function putLarge(
  client: FilesClient,
  target: string,
  name: string,
  size: number,
  chunks: AsyncIterable<Uint8Array>,
): Promise<void> {
  const uploadUrl = await openSession(client, target, name);
  try {
    await putChunks(client, uploadUrl, size, chunks);
  } catch (error) {
    await client.send(uploadUrl, { method: 'DELETE' }, false).catch(() => undefined);
    throw error;
  }
}

/**
 * Sends a file into a OneDrive folder. Up to 4 MB it is held in memory for one PUT; larger files
 * go through an upload session in 5 MiB pieces, one piece in memory at a time. Nothing touches
 * disk, and a name that already exists is kept: OneDrive renames the new file.
 */
export async function uploadFile(
  client: FilesClient,
  folder: DriveItem,
  fileName: string,
  size: number,
  chunks: AsyncIterable<Uint8Array>,
): Promise<void> {
  if (size > MAX_UPLOAD_BYTES) {
    throw new FilesError('too-large', TOO_LARGE_MESSAGE);
  }
  const name = safeName(fileName);
  const target = `${itemUrl(folder.driveId, folder.id)}:/${encodeURIComponent(name)}`;
  if (size <= SMALL_UPLOAD_LIMIT) {
    await putSmall(client, target, await collect(chunks, size));
    return;
  }
  await putLarge(client, target, name, size, chunks);
}
