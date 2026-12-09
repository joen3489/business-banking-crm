import { verify } from 'node:crypto';
import { AppError } from '../errors.ts';
import type { KeyCache } from './jwks.ts';

const CLOCK_SKEW_SECONDS = 300;

export type IdTokenClaims = {
  oid: string;
  name: string | null;
  email: string | null;
  roles: string[];
};

export type ExpectedToken = { tenantId: string; clientId: string; nonce: string };

type Payload = Record<string, unknown>;

/** The reason is the code; the message is the same for every failure. */
function reject(reason: string): never {
  throw new AppError(400, 'Sign-in could not be verified', reason);
}

function decodePart(part: string): Payload {
  try {
    const value: unknown = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      return value as Payload;
    }
  } catch {
    return reject('malformed');
  }
  return reject('malformed');
}

function checkClaims(payload: Payload, expected: ExpectedToken, nowSeconds: number): void {
  const issuer = `https://login.microsoftonline.com/${expected.tenantId}/v2.0`;
  const checks: Array<[reason: string, ok: boolean]> = [
    ['bad_issuer', payload.iss === issuer],
    ['bad_audience', payload.aud === expected.clientId],
    ['bad_tenant', payload.tid === expected.tenantId],
    ['bad_nonce', payload.nonce === expected.nonce],
    ['no_oid', typeof payload.oid === 'string' && payload.oid !== ''],
  ];
  for (const [reason, ok] of checks) {
    if (!ok) {
      reject(reason);
    }
  }
  const { exp, nbf } = payload;
  if (typeof exp !== 'number' || exp + CLOCK_SKEW_SECONDS < nowSeconds) {
    reject('expired');
  }
  if (typeof nbf === 'number' && nbf - CLOCK_SKEW_SECONDS > nowSeconds) {
    reject('not_yet_valid');
  }
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

function toClaims(payload: Payload): IdTokenClaims {
  const roles = Array.isArray(payload.roles)
    ? payload.roles.filter((role): role is string => typeof role === 'string')
    : [];
  const email = text(payload.preferred_username) ?? text(payload.email);
  return {
    oid: payload.oid as string,
    name: text(payload.name),
    email: email === null ? null : email.toLowerCase(),
    roles,
  };
}

/** Checks an id_token: RS256 signature from the tenant's keys, then issuer, audience, tenant, times and nonce. */
export async function verifyIdToken(
  token: string,
  keys: KeyCache,
  expected: ExpectedToken,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<IdTokenClaims> {
  const parts = token.split('.');
  const [headerPart, payloadPart, signaturePart] = parts;
  if (parts.length !== 3 || !headerPart || !payloadPart) {
    return reject('malformed');
  }
  const header = decodePart(headerPart);
  if (header.alg !== 'RS256') {
    return reject('bad_alg');
  }
  if (!signaturePart) {
    return reject('bad_signature');
  }
  const key = typeof header.kid === 'string' ? await keys.find(header.kid) : undefined;
  if (!key) {
    return reject('unknown_kid');
  }
  const signed = Buffer.from(`${headerPart}.${payloadPart}`);
  if (!verify('RSA-SHA256', signed, key, Buffer.from(signaturePart, 'base64url'))) {
    return reject('bad_signature');
  }
  const payload = decodePart(payloadPart);
  checkClaims(payload, expected, nowSeconds);
  return toClaims(payload);
}
