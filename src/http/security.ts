import type { IncomingMessage } from 'node:http';
import { Readable } from 'node:stream';
import { AppError } from '../errors.ts';

export const BODY_LIMIT_BYTES = 64 * 1024;

export const SECURITY_HEADERS: Record<string, string> = {
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; " +
    "connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cache-Control': 'no-store',
  // Browsers only honour this over HTTPS, so it is harmless in local development.
  'Strict-Transport-Security': 'max-age=31536000',
};

/**
 * Refuses a POST unless it comes from this server's own origin. With `expectedOrigin` (entra mode:
 * the configured public origin) the Origin header is compared with it; otherwise with the Host header.
 */
export function assertSameOrigin(req: IncomingMessage, expectedOrigin?: string): void {
  const origin = req.headers.origin;
  // Under Referrer-Policy: no-referrer, browsers send `Origin: null` on same-origin form posts.
  // Treat it as absent, so Sec-Fetch-Site (which pages cannot set) decides below.
  if (origin && origin !== 'null') {
    if (!originMatches(req, origin, expectedOrigin)) {
      throw new AppError(403, 'Cross-origin request refused');
    }
    return;
  }
  if (req.headers['sec-fetch-site'] !== 'same-origin') {
    throw new AppError(403, 'Missing Origin header');
  }
}

function originMatches(
  req: IncomingMessage,
  origin: string,
  expectedOrigin: string | undefined,
): boolean {
  try {
    const parsed = new URL(origin);
    return expectedOrigin === undefined
      ? parsed.host === req.headers.host
      : parsed.origin === expectedOrigin;
  } catch {
    return false;
  }
}

export const SLOW_REQUEST_MS = 500;

export type RequestLog = {
  requestId: string;
  method: string;
  /** The matched route pattern (`/deals/:id`), never the raw path, query or an id. */
  route: string;
  status: number;
  ms: number;
  userId: string | null;
  role: string | null;
};

/**
 * One JSON line per request. It holds the route pattern, status, duration and who asked; query
 * strings, bodies, emails and names never reach it. A slow request or a server error is a warning.
 */
export function requestLogLine(entry: RequestLog, at: Date = new Date()): string {
  const slow = entry.ms > SLOW_REQUEST_MS;
  const level = slow || entry.status >= 500 ? 'warn' : 'info';
  return JSON.stringify({
    time: at.toISOString(),
    level,
    ...entry,
    ...(slow ? { slow: true } : {}),
  });
}

export function readLimitedBody(req: IncomingMessage): Promise<string> {
  const declared = Number(req.headers['content-length'] ?? 0);
  if (declared > BODY_LIMIT_BYTES) {
    return Promise.reject(new AppError(413, 'Request body too large'));
  }
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > BODY_LIMIT_BYTES) {
        reject(new AppError(413, 'Request body too large'));
        req.removeAllListeners('data');
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/**
 * The request body as a web stream that fails with 413 as soon as more than `limit` bytes arrive,
 * so an oversize upload is never buffered whole. `exceeded()` tells the caller why a read failed.
 */
export function limitedStream(req: IncomingMessage, limit: number) {
  const declared = Number(req.headers['content-length'] ?? 0);
  if (declared > limit) {
    throw new AppError(413, 'Request body too large');
  }
  let size = 0;
  let over = false;
  async function* chunks(): AsyncGenerator<Buffer> {
    for await (const chunk of req as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > limit) {
        over = true;
        throw new AppError(413, 'Request body too large');
      }
      yield chunk;
    }
  }
  const stream = Readable.toWeb(Readable.from(chunks())) as unknown as ReadableStream<Uint8Array>;
  return { stream, exceeded: () => over };
}
