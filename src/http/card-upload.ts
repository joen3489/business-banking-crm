import type { IncomingMessage } from 'node:http';
import { MAX_PHOTO_BYTES, discardPhoto, storePhoto } from '../cards/photo-store.ts';
import type { StoredPhoto } from '../cards/photo-store.ts';
import { ocrEnabled } from '../cards/ocr.ts';
import { filesEnabled } from '../mail/consent.ts';
import { AppError } from '../errors.ts';
import { MultipartReader, boundaryOf } from './multipart.ts';
import { resolvePickers } from './pages/picker.ts';
import type { RouteContext } from './router.ts';

/** A card request is one photo and some small fields; nothing near this much more is read. */
export const MAX_REQUEST_BYTES = MAX_PHOTO_BYTES + 64 * 1024;
/** The card text may arrive long and is cut after parsing starts; other fields are small. */
const CARD_TEXT_BYTES = 64 * 1024;
const FIELD_BYTES = 16 * 1024;
const TOO_LARGE = 'This upload is too large. Photos over 15 MB cannot be used here.';

/** What a card request held so far. It is filled as parts arrive, so a failure still has the fields read. */
export type Received = {
  form: URLSearchParams;
  photo: StoredPhoto | null;
  photoNote: string | null;
};

export function emptyReceived(): Received {
  return { form: new URLSearchParams(), photo: null, photoNote: null };
}

export type LimitedRequest = AsyncIterable<Uint8Array> & {
  /** Reads and drops what is left of the request, so a reply can follow; never throws. */
  discard: () => Promise<void>;
};

/** The request as a stream that fails with 413 once more than `limit` bytes have arrived. */
export function limitedRequest(
  req: IncomingMessage,
  limit: number,
  message = TOO_LARGE,
): LimitedRequest {
  if (Number(req.headers['content-length'] ?? 0) > limit) {
    throw new AppError(413, message);
  }
  const source = (req as AsyncIterable<Uint8Array>)[Symbol.asyncIterator]();
  let total = 0;
  const next = async (): Promise<IteratorResult<Uint8Array>> => {
    const step = await source.next();
    total += step.done ? 0 : step.value.length;
    if (total > limit) {
      throw new AppError(413, message);
    }
    return step;
  };
  const discard = async (): Promise<void> => {
    try {
      for (let step = await next(); !step.done; step = await next()) {
        void step;
      }
    } catch {
      // Over the limit, or the client went away: either way there is nothing more to wait for.
    }
  };
  return { [Symbol.asyncIterator]: () => ({ next }), discard };
}

async function keepPhoto(
  context: RouteContext,
  part: { body: AsyncIterable<Uint8Array> },
  received: Received,
): Promise<void> {
  if (!filesEnabled(context.auth) && !ocrEnabled()) {
    for await (const chunk of part.body) {
      void chunk;
    }
    received.photoNote = 'off';
    return;
  }
  received.photo = await storePhoto(context.actor.id, part.body);
}

async function readParts(
  context: RouteContext,
  request: LimitedRequest,
  boundary: string,
  received: Received,
): Promise<void> {
  const reader = new MultipartReader(request, boundary);
  let checked = false;
  let photoParts = 0;
  for (let part = await reader.next(); part; part = await reader.next()) {
    if (part.fileName === null) {
      const limit = part.name === 'cardText' ? CARD_TEXT_BYTES : FIELD_BYTES;
      const value = await reader.text(part, limit);
      received.form.append(part.name, value);
      if (part.name === '_csrf') {
        context.verifyCsrf(value);
        checked = true;
      }
    } else if (!checked) {
      throw new AppError(403, 'Invalid CSRF token');
    } else if (part.name === 'photo') {
      photoParts += 1;
      if (photoParts > 1) {
        throw new AppError(400, 'Send one photo at a time.');
      }
      await keepPhoto(context, part, received);
    }
  }
  if (!checked) {
    throw new AppError(403, 'Invalid CSRF token');
  }
}

/**
 * Reads the card form into `received`. The CSRF field is checked before any file is written and
 * again after the last part, so a request without one is refused whatever it holds. When anything
 * fails, a photo stored on the way is deleted and the rest of the request is read and dropped, so
 * the error page can be sent; the body is never read twice.
 */
export async function receive(context: RouteContext, received: Received): Promise<void> {
  const boundary = boundaryOf(context.req.headers['content-type']);
  if (!boundary) {
    const body = new URLSearchParams(await context.readBody());
    context.verifyCsrf(body.get('_csrf'));
    resolvePickers(context.db, body);
    received.form = body;
    return;
  }
  const request = limitedRequest(context.req, MAX_REQUEST_BYTES);
  try {
    await readParts(context, request, boundary, received);
    resolvePickers(context.db, received.form);
  } catch (error) {
    discardPhoto(received.photo);
    received.photo = null;
    await request.discard();
    throw error;
  }
}
