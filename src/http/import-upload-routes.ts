import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { AppError } from '../errors.ts';
import { commitUpload, dryRunUpload, importDir, isKind, storeUpload } from '../import/uploads.ts';
import type { StoredUpload } from '../import/uploads.ts';
import { MAX_UPLOAD_BYTES } from '../import/uploads.ts';
import { limitedRequest } from './card-upload.ts';
import type { LimitedRequest } from './card-upload.ts';
import { redirect } from './forms.ts';
import { importsPage } from './pages/import-pages.ts';
import { MultipartReader, boundaryOf } from './multipart.ts';
import { csvResult } from './pages/widgets.ts';
import { htmlResult } from './router.ts';
import type { RouteContext, RouteResult } from './router.ts';

const TOO_LARGE = 'This file is over 10 MB. Split it and upload the parts.';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Received = { kind: string; stored: StoredUpload | null };

/** Reads the form: the CSRF token and the kind come before the file, so nothing is stored for a bad request. */
async function readParts(
  context: RouteContext,
  request: LimitedRequest,
  boundary: string,
  received: Received,
): Promise<void> {
  const reader = new MultipartReader(request, boundary);
  let checked = false;
  for (let part = await reader.next(); part; part = await reader.next()) {
    if (part.fileName === null) {
      const value = await reader.text(part);
      if (part.name === '_csrf') {
        context.verifyCsrf(value);
        checked = true;
      } else if (part.name === 'kind') {
        received.kind = value;
      }
    } else if (!checked) {
      throw new AppError(403, 'Invalid CSRF token');
    } else if (part.name === 'file' && !received.stored && isKind(received.kind)) {
      received.stored = await storeUpload(part.body, part.fileName);
    } else {
      throw new AppError(400, 'Choose what is in the file, then the file.');
    }
  }
  if (!checked) {
    throw new AppError(403, 'Invalid CSRF token');
  }
}

/** The upload, then a dry run as the signed-in admin; the admin lands on the batch page. */
export async function uploadAndCheck(context: RouteContext): Promise<RouteResult> {
  const boundary = boundaryOf(context.req.headers['content-type']);
  if (!boundary) {
    throw new AppError(400, 'The upload was not understood.');
  }
  const request = limitedRequest(context.req, MAX_UPLOAD_BYTES + 64 * 1024, TOO_LARGE);
  const received: Received = { kind: '', stored: null };
  try {
    await readParts(context, request, boundary, received);
    if (!received.stored || !isKind(received.kind)) {
      throw new AppError(400, 'Choose what is in the file, then the file.');
    }
    const result = runDry(context, received.kind, received.stored);
    return redirect(`/admin/imports/${encodeURIComponent(result.batchId)}?notice=dryrun`);
  } catch (error) {
    if (received.stored) {
      rmSync(join(received.stored.path, '..'), { recursive: true, force: true });
    }
    await request.discard();
    if (error instanceof AppError) {
      // The body is gone, so the generic form redraw cannot run: answer with the Imports page.
      const shown = importsPage(context.db, { error: error.message });
      return { ...htmlResult(error.status, shown) };
    }
    throw error;
  }
}

function runDry(
  context: RouteContext,
  kind: Parameters<typeof dryRunUpload>[2],
  stored: StoredUpload,
) {
  try {
    return dryRunUpload(context.db, context.actor.id, kind, stored);
  } catch (error) {
    if (error instanceof Error && !(error instanceof AppError)) {
      throw new AppError(400, `The file could not be read: ${error.message}`);
    }
    throw error;
  }
}

/** Commits what the dry run read. A changed file or mapping is refused; the batch page says so. */
export function commitStored(context: RouteContext, form: URLSearchParams): RouteResult {
  const leaveOut = form.get('leaveOut') === '1';
  const result = commitUpload(context.db, context.actor.id, context.params.id ?? '', leaveOut);
  const left = result.summary.leftOutRows ? '?notice=leftout' : '';
  const notice = result.summary.errors.length === 0 ? '?notice=committed' : left;
  return redirect(`/admin/imports/${encodeURIComponent(result.batchId)}${notice}`);
}

/** The failed rows of a batch, as the CSV written beside its report. */
export function failedRowsDownload(context: RouteContext): RouteResult {
  const id = context.params.id ?? '';
  const path = join(importDir(), `${id}-failed-rows.csv`);
  if (!UUID.test(id) || !existsSync(path)) {
    throw new AppError(404, 'No failed rows for this import');
  }
  const body = readFileSync(path, 'utf8');
  const lines = body.split('\n').filter(Boolean).length;
  const base = csvResult('failed-rows.csv', []);
  return { ...base, body, rowCount: Math.max(lines - 1, 0) };
}
