import { EnrichmentError } from './types.ts';

type Json = Record<string, unknown>;

const STATUS_SENTENCES: Record<number, string> = {
  401: 'Apollo refused the key',
  403: 'Apollo refused the key',
  422: 'Apollo needs a domain or name',
};
const RATE_SENTENCE = "Apollo's rate limit was reached; try again later";

/** Apollo puts its code in `error_details.code`, or at the root as `error_code`. */
function errorCode(json: Json): string | null {
  const details = json.error_details;
  const inner = details !== null && typeof details === 'object' ? (details as Json).code : null;
  const code = inner ?? json.error_code;
  return typeof code === 'string' && /^[A-Za-z0-9_.-]{1,60}$/.test(code) ? code : null;
}

export function failure(status: number, json: Json, retryAfter: number | null): EnrichmentError {
  const code = errorCode(json);
  if (status === 429) {
    return new EnrichmentError(RATE_SENTENCE, {
      kind: 'rate_limited',
      code,
      retryAfterSeconds: retryAfter ?? 60,
    });
  }
  const known = STATUS_SENTENCES[status];
  const sentence =
    known ??
    (status >= 500
      ? 'Apollo had an internal problem. Try again later.'
      : `Apollo answered with status ${status}.`);
  return new EnrichmentError(sentence, { code });
}
