import type { IncomingMessage } from 'node:http';
import { isIP } from 'node:net';

/** Loopback and private addresses: where a reverse proxy on the same host or network connects from. */
const NEARBY = [
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^172\.(?:1[6-9]|2\d|3[01])\./,
  /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./,
  /^::1$/,
  /^f[cd][0-9a-f]{2}:/i,
];

function isNearby(address: string): boolean {
  const plain = address.replace(/^::ffff:/i, '');
  return NEARBY.some((pattern) => pattern.test(plain));
}

/**
 * The address a request came from, used to count sign-in attempts per client. When the connection
 * comes from a loopback or private address (the reverse proxy), the last `X-Forwarded-For` entry,
 * which that proxy added, names the client; entries a client wrote itself come before it and are ignored.
 */
export function clientAddress(req: IncomingMessage): string {
  const remote = req.socket.remoteAddress ?? 'unknown';
  const forwarded = req.headers['x-forwarded-for'];
  const header = Array.isArray(forwarded) ? forwarded.join(',') : (forwarded ?? '');
  const last = header.split(',').at(-1)?.trim() ?? '';
  return isNearby(remote) && isIP(last) !== 0 ? last : remote;
}

/** Whether the browser reached the site over https, directly or through a proxy that says so. */
export function requestIsHttps(req: IncomingMessage): boolean {
  const encrypted = (req.socket as { encrypted?: boolean }).encrypted === true;
  const proto = req.headers['x-forwarded-proto'];
  const first = (Array.isArray(proto) ? proto[0] : proto)?.split(',')[0]?.trim().toLowerCase();
  return encrypted || first === 'https';
}

/** A request made on the server itself: from a loopback address and through no proxy. */
export function isInternalCheck(req: IncomingMessage): boolean {
  const remote = (req.socket.remoteAddress ?? '').replace(/^::ffff:/i, '');
  const proxied =
    req.headers['x-forwarded-for'] !== undefined || req.headers.forwarded !== undefined;
  return (remote.startsWith('127.') || remote === '::1') && !proxied;
}
