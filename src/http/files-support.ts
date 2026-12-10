import { AppError } from '../errors.ts';
import { filesEnabled, libraryEnabled } from '../mail/consent.ts';
import { FilesError } from '../microsoft/files.ts';
import type { FilesClient } from '../microsoft/files.ts';
import { viewerFiles, viewerLibrary } from '../microsoft/viewer.ts';
import { libraryViewerMessage, viewerMessage } from './files-data.ts';
import type { MultipartReader } from './multipart.ts';
import type { RouteContext } from './router.ts';

const DEFAULT_PARENT = 'CRM Deals';

/** Where the folders go in the banker's OneDrive. */
export function parentPath(): string {
  return process.env.CRM_MS_FILES_PARENT?.trim() || DEFAULT_PARENT;
}

/** The viewer's own OneDrive client, or a plain refusal in words. */
export async function requireClient(context: RouteContext): Promise<FilesClient> {
  const viewer = await viewerFiles(context.db, context.auth, context.actor);
  if (viewer.status !== 'ok') {
    throw new AppError(400, viewerMessage(viewer.status));
  }
  return viewer.client;
}

/** The viewer's own client for the team library, asked for the library permission. */
export async function requireLibraryClient(context: RouteContext): Promise<FilesClient> {
  const viewer = await viewerLibrary(context.db, context.auth, context.actor);
  if (viewer.status !== 'ok') {
    throw new AppError(400, libraryViewerMessage(viewer.status));
  }
  return viewer.client;
}

/** Runs a OneDrive call, turning its plain failure into a 400 that shows on the form. */
export async function plainly<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof FilesError) {
      throw new AppError(400, error.message);
    }
    throw error;
  }
}

export function requireEnabled(context: RouteContext): void {
  if (!filesEnabled(context.auth)) {
    throw new AppError(404, 'Files are not turned on.');
  }
}

export function requireLibraryOn(context: RouteContext): void {
  if (!libraryEnabled(context.auth)) {
    throw new AppError(404, 'The team library is not turned on yet.');
  }
}

/** Reads the form fields that come before the file; the CSRF token must be the first thing checked. */
export async function readUploadFile(context: RouteContext, reader: MultipartReader) {
  let checked = false;
  for (;;) {
    const part = await reader.next();
    if (!part) {
      return null;
    }
    if (part.fileName !== null) {
      if (!checked) {
        throw new AppError(403, 'Invalid CSRF token');
      }
      return part;
    }
    const value = await reader.text(part);
    if (part.name === '_csrf') {
      context.verifyCsrf(value);
      checked = true;
    }
  }
}

export function declaredFileSize(
  context: RouteContext,
  reader: MultipartReader,
  offset: number,
): number {
  const total = Number(context.req.headers['content-length']);
  if (!Number.isInteger(total)) {
    throw new AppError(411, 'The upload needs a known size.');
  }
  return total - offset - reader.trailerBytes;
}
