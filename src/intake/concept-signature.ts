import { createHmac, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { AppError } from '../errors.ts';

export const MIN_SECRET_BYTES = 32;
export const MAX_SKEW_SECONDS = 300;
export const INTAKE_BODY_LIMIT = 256 * 1024;

/** The concept app's shared secrets and its https origin, from CRM_CONCEPT_*. */
export type ConceptConfig = {
  secret: string;
  previousSecret?: string;
  origin: string;
};

function requireLongSecret(value: string): void {
  if (value && Buffer.byteLength(value) < MIN_SECRET_BYTES) {
    throw new Error(`CRM_CONCEPT_SECRET values must be at least ${MIN_SECRET_BYTES} bytes`);
  }
}

/** Reads the environment. Returns null when nothing is set; throws on a secret or origin that is unusable. */
export function loadConceptConfig(env: Record<string, string | undefined>): ConceptConfig | null {
  const values = [
    env.CRM_CONCEPT_SECRET,
    env.CRM_CONCEPT_SECRET_PREVIOUS,
    env.CRM_CONCEPT_ORIGIN,
  ].map((value) => value?.trim() ?? '');
  const [secret = '', previous = '', origin = ''] = values;
  if (values.every((value) => !value)) {
    return null;
  }
  requireLongSecret(secret);
  requireLongSecret(previous);
  const parsed = origin ? new URL(origin) : null;
  if (!secret || parsed?.protocol !== 'https:') {
    throw new Error('Concept intake needs CRM_CONCEPT_SECRET and an https CRM_CONCEPT_ORIGIN');
  }
  return { secret, previousSecret: previous || undefined, origin: parsed.origin };
}

/** The secrets long enough to use; an empty list means intake is not configured. */
export function usableSecrets(config: ConceptConfig | undefined): string[] {
  const secrets = [config?.secret, config?.previousSecret];
  return secrets.filter(
    (secret): secret is string => !!secret && Buffer.byteLength(secret) >= MIN_SECRET_BYTES,
  );
}

function header(req: IncomingMessage, name: string): string {
  const value = req.headers[name];
  return (Array.isArray(value) ? value[0] : value) ?? '';
}

/** `v1=<hex HMAC-SHA256(secret, "v1:" + timestamp + ":" + raw body)>`. */
export function signConcept(secret: string, timestamp: string, body: Buffer | string): string {
  const mac = createHmac('sha256', secret).update(`v1:${timestamp}:`).update(body).digest('hex');
  return `v1=${mac}`;
}

/** Checks the timestamp header before the body is read: missing or outside the window is 401. */
export function checkTimestamp(req: IncomingMessage, nowMs: number): string {
  const timestamp = header(req, 'x-concept-timestamp');
  if (!/^\d{1,12}$/.test(timestamp)) {
    throw new AppError(401, 'Missing or malformed timestamp');
  }
  if (Math.abs(nowMs / 1000 - Number(timestamp)) > MAX_SKEW_SECONDS) {
    throw new AppError(401, 'Timestamp outside the allowed window');
  }
  return timestamp;
}

/** Constant-time check over the raw bytes against every usable secret; each is always computed. */
export function checkSignature(
  req: IncomingMessage,
  secrets: string[],
  timestamp: string,
  body: Buffer,
): void {
  const supplied = Buffer.from(header(req, 'x-concept-signature'));
  let matched = false;
  for (const secret of secrets) {
    const expected = Buffer.from(signConcept(secret, timestamp, body));
    const same = expected.length === supplied.length && timingSafeEqual(expected, supplied);
    matched = matched || same;
  }
  if (!matched) {
    throw new AppError(401, 'Invalid signature');
  }
}

/** The raw request bytes, refused with 413 as soon as more than the limit arrives. */
export async function readRawBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  if (Number(req.headers['content-length'] ?? 0) > limit) {
    throw new AppError(413, 'Request body too large');
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) {
      throw new AppError(413, 'Request body too large');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
