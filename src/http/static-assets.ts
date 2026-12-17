import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import type { IncomingMessage } from 'node:http';
import type { RouteResult } from './router.ts';

const gzipAsync = promisify(gzip);

function staticFile(name: string): string {
  return readFileSync(join(import.meta.dirname, 'static', name), 'utf8');
}

/** The stylesheet is kept in parts under 400 lines each and served as one file, in this order. */
export const STYLESHEET_PARTS = [
  'tokens.css',
  'base.css',
  'shell.css',
  'components.css',
  'forms.css',
  'pages.css',
  'directory.css',
  'deals.css',
  'activity.css',
  'reports.css',
  'charts.css',
  'mail.css',
  'stack.css',
  'phone.css',
  'phone-pages.css',
  'lists.css',
  'phone-rows.css',
  'prep.css',
  'pipeline-page.css',
  'record.css',
  'tip.css',
  'search.css',
  'follow-through.css',
  'theme.css',
  'theme-pages.css',
];

const STYLESHEET = STYLESHEET_PARTS.map(staticFile).join('\n');
/** Computed once at boot: a change to any part changes the URL. */
const STYLESHEET_HASH = createHash('sha256').update(STYLESHEET).digest('hex').slice(0, 12);
const CSS_TYPE = 'text/css; charset=utf-8';

/** The URL pages link to; it changes whenever the stylesheet does. */
export const STYLESHEET_URL = `/static/styles.${STYLESHEET_HASH}.css`;

/** The hashed stylesheet: cached for a year, since its URL changes with its content. */
export function hashedStylesheet(): RouteResult {
  return {
    status: 200,
    type: CSS_TYPE,
    body: STYLESHEET,
    headers: { 'Cache-Control': 'public, max-age=31536000, immutable' },
  };
}

/** The stable URL, kept for old links and bookmarks: the same content with a short cache. */
export function plainStylesheet(): RouteResult {
  return {
    status: 200,
    type: CSS_TYPE,
    body: STYLESHEET,
    headers: { 'Cache-Control': 'public, max-age=300' },
  };
}

export function isStylesheetFile(name: string): boolean {
  return name === `styles.${STYLESHEET_HASH}.css`;
}

const COMPRESSIBLE = /^(text\/(html|css|csv)|application\/json)/;
const MIN_COMPRESSED_BYTES = 1024;

function acceptsGzip(req: IncomingMessage): boolean {
  const header = req.headers['accept-encoding'];
  const value = Array.isArray(header) ? header.join(',') : (header ?? '');
  return value.split(',').some((part) => {
    const [name = '', ...rest] = part.trim().toLowerCase().split(';');
    const weight = rest.find((item) => item.trim().startsWith('q='));
    return name === 'gzip' && (weight === undefined || Number(weight.trim().slice(2)) > 0);
  });
}

export type Encoded = { body: string | Uint8Array; headers: Record<string, string> };

/** Gzips HTML, CSS, CSV and JSON bodies when the client accepts it; anything else is sent as is. */
export async function encodeBody(req: IncomingMessage, result: RouteResult): Promise<Encoded> {
  const body = result.bodyBytes ?? result.body ?? '';
  const size = typeof body === 'string' ? Buffer.byteLength(body) : body.byteLength;
  if (!result.type || !COMPRESSIBLE.test(result.type)) {
    return { body, headers: {} };
  }
  const vary = { Vary: 'Accept-Encoding' };
  if (size < MIN_COMPRESSED_BYTES || !acceptsGzip(req)) {
    return { body, headers: vary };
  }
  return { body: await gzipAsync(body), headers: { ...vary, 'Content-Encoding': 'gzip' } };
}
