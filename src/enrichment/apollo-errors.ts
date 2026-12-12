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

const PEOPLE_422 = 'Apollo could not read that request';

/** A refused key (401 or 403) pauses the provider for a day; `people` is for the two people calls. */
export function failure(
  status: number,
  json: Json,
  retryAfter: number | null,
  people = false,
): EnrichmentError {
  const code = errorCode(json);
  if (status === 429) {
    return new EnrichmentError(RATE_SENTENCE, {
      kind: 'rate_limited',
      code,
      retryAfterSeconds: retryAfter ?? 60,
    });
  }
  if (status === 401 || status === 403) {
    return new EnrichmentError(STATUS_SENTENCES[status] ?? '', { kind: 'refused', code });
  }
  return new EnrichmentError(sentenceOf(status, people), { code });
}

function sentenceOf(status: number, people: boolean): string {
  if (status === 422 && people) {
    return PEOPLE_422;
  }
  if (STATUS_SENTENCES[status]) {
    return STATUS_SENTENCES[status];
  }
  return status >= 500
    ? 'Apollo had an internal problem. Try again later.'
    : `Apollo answered with status ${status}.`;
}
