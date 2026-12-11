import { isLocalOrigin } from '../auth/actor.ts';
import { EnrichmentError } from './types.ts';

const TIMEOUT_MS = 30_000;
const MAX_BYTES = 5 * 1024 * 1024;

export type HttpLimits = { timeoutMs?: number; maxBytes?: number };
export type Reply = { status: number; json: Record<string, unknown>; retryAfter: number | null };

/**
 * The scheme, host and port of a provider address, and nothing else. Only https is allowed (a
 * local address may use http, for tests); an address with a username or password is refused.
 */
export function originOf(address: string, setting: string): string {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    throw new Error(`${setting} is not a web address`);
  }
  if (url.username || url.password) {
    throw new Error(`${setting} must not carry a username or password`);
  }
  if (url.protocol !== 'https:' && !isLocalOrigin(url.origin)) {
    throw new Error(`${setting} must be https unless it is localhost`);
  }
  return url.origin;
}

async function readChunks(response: Response, limit: number): Promise<Uint8Array[]> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body?.getReader();
  for (let part = await reader?.read(); part && !part.done; part = await reader?.read()) {
    size += part.value.byteLength;
    if (size > limit) {
      await reader?.cancel();
      throw new TooLarge();
    }
    chunks.push(part.value);
  }
  return chunks;
}

class TooLarge extends Error {}

function sizeText(bytes: number): string {
  const megabytes = bytes / (1024 * 1024);
  return megabytes >= 1
    ? `${Number(megabytes.toFixed(1))} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

async function readCapped(response: Response, limit: number, who: string): Promise<string> {
  const tooLarge = new EnrichmentError(
    `${who} answered with more than ${sizeText(limit)}, which the CRM refuses.`,
  );
  if (Number(response.headers.get('content-length') ?? 0) > limit) {
    throw tooLarge;
  }
  try {
    return Buffer.concat(await readChunks(response, limit)).toString('utf8');
  } catch (error) {
    throw error instanceof TooLarge ? tooLarge : new EnrichmentError(slowOrLost(error, who));
  }
}

function slowOrLost(error: unknown, who: string): string {
  const name = error instanceof Error ? error.name : '';
  return name === 'TimeoutError' || name === 'AbortError'
    ? `${who} did not answer within 30 seconds.`
    : `The CRM lost the connection to ${who} while reading its answer.`;
}

function sendSentence(error: unknown, who: string): string {
  if (error instanceof Error && error.name === 'TimeoutError') {
    return slowOrLost(error, who);
  }
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause.message : '';
  return /redirect/i.test(cause)
    ? `${who} answered with a redirect, which the CRM does not follow.`
    : `The CRM could not reach ${who}. Check the network path.`;
}

function parseBody(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text);
    return value !== null && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

async function send(
  fetcher: typeof fetch,
  request: { method: 'GET' | 'POST'; url: string; headers: Record<string, string> },
  who: string,
  timeoutMs: number,
): Promise<Response> {
  try {
    return await fetcher(request.url, {
      method: request.method,
      headers: { ...request.headers, Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new EnrichmentError(sendSentence(error, who));
  }
}

/** Seconds from `retry-after`, given as a number of seconds or as an HTTP date; at most a day. */
function retryAfterOf(response: Response): number | null {
  const raw = response.headers.get('retry-after')?.trim() ?? '';
  const date = /^\d+(\.\d+)?$/.test(raw) ? NaN : Date.parse(raw);
  const wait = Number.isNaN(date) ? Number(raw) : (date - Date.now()) / 1000;
  return Number.isFinite(wait) && wait > 0 ? Math.min(Math.round(wait), 86_400) : null;
}

/**
 * One GET that returns the status and the parsed JSON body. A redirect is refused (it would hand
 * the key to another address); a slow, oversized or unreadable answer is a fixed sentence. An error
 * status with a body that is not JSON gets an empty object, and a good status with one is refused.
 */
export async function getJson(
  fetcher: typeof fetch,
  url: string,
  headers: Record<string, string>,
  who: string,
  limits: HttpLimits = {},
): Promise<Reply> {
  return requestJson(fetcher, { method: 'GET', url, headers }, who, limits);
}

/** The same as `getJson` for a POST whose parameters are in the query string and which has no body. */
export async function postJson(
  fetcher: typeof fetch,
  url: string,
  headers: Record<string, string>,
  who: string,
  limits: HttpLimits = {},
): Promise<Reply> {
  return requestJson(fetcher, { method: 'POST', url, headers }, who, limits);
}

async function requestJson(
  fetcher: typeof fetch,
  request: { method: 'GET' | 'POST'; url: string; headers: Record<string, string> },
  who: string,
  limits: HttpLimits,
): Promise<Reply> {
  const response = await send(fetcher, request, who, limits.timeoutMs ?? TIMEOUT_MS);
  if (response.status >= 300 && response.status < 400) {
    throw new EnrichmentError(`${who} answered with a redirect, which the CRM does not follow.`);
  }
  const parsed = parseBody(await readCapped(response, limits.maxBytes ?? MAX_BYTES, who));
  if (parsed === null && response.ok) {
    throw new EnrichmentError(`${who} answered in a form the CRM does not know.`);
  }
  return { status: response.status, json: parsed ?? {}, retryAfter: retryAfterOf(response) };
}
