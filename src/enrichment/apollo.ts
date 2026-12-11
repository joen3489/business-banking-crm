import { stateCode, withinRange } from './fields.ts';
import { getJson } from './http.ts';
import type { HttpLimits } from './http.ts';
import { EnrichmentError } from './types.ts';
import type { CompanyQuery, EnrichmentProvider, FactValue } from './types.ts';

export const APOLLO_URL = 'https://api.apollo.io';
const PATH = '/api/v1/organizations/enrich';
const WHO = 'Apollo';
const KEYWORD_LIMIT = 10;
const ELSEWHERE = 'Apollo found a company with that name elsewhere; not kept';

export type ApolloConfig = { apiKey: string; baseUrl: string } & HttpLimits;

type Json = Record<string, unknown>;

/** The query Apollo is sent: the domain and the name, or the name alone when there is no domain. */
export function apolloParams(query: CompanyQuery): Record<string, string> {
  return query.domain ? { name: query.name, domain: query.domain } : { name: query.name };
}

/** A name-only lookup is trusted only when the result is in the company's own city and state. */
export function sameCityAndState(query: CompanyQuery, org: Json): boolean {
  const city = String(org.city ?? '')
    .trim()
    .toLowerCase();
  const state = String(org.state ?? '');
  if (!query.city || !query.state || !city || !state) {
    return false;
  }
  return city === query.city.trim().toLowerCase() && stateCode(state) === stateCode(query.state);
}

function text(field: string, value: unknown): FactValue[] {
  return typeof value === 'string' && value.trim()
    ? [{ field, text: value.trim().slice(0, 1000) }]
    : [];
}

function list(field: string, value: unknown, limit = 50): FactValue[] {
  const items = Array.isArray(value) ? value.filter((item) => typeof item === 'string') : [];
  const joined = items.slice(0, limit).join(', ');
  return joined ? [{ field, text: joined.slice(0, 1000) }] : [];
}

function whole(field: string, value: unknown): FactValue[] {
  const number = typeof value === 'string' ? Number(value) : value;
  return typeof number === 'number' && Number.isInteger(number) && withinRange(field, number)
    ? [{ field, int: number }]
    : [];
}

function money(field: string, value: unknown): FactValue[] {
  const number = typeof value === 'string' ? Number(value) : value;
  const cents = typeof number === 'number' ? Math.round(number * 100) : NaN;
  return Number.isFinite(cents) && withinRange(field, cents) ? [{ field, cents }] : [];
}

/** The allow-list: only these fields of Apollo's `organization` are kept; the rest is dropped. */
export function organizationFacts(org: Json): FactValue[] {
  return [
    ...text('organization_id', org.id),
    ...text('name', org.name),
    ...text('website_url', org.website_url),
    ...text('linkedin_url', org.linkedin_url),
    ...text('phone', org.phone),
    ...text('industry', org.industry),
    ...list('naics_codes', org.naics_codes),
    ...list('sic_codes', org.sic_codes),
    ...list('keywords', org.keywords, KEYWORD_LIMIT),
    ...whole('estimated_num_employees', org.estimated_num_employees),
    ...money('annual_revenue', org.annual_revenue),
    ...whole('founded_year', org.founded_year),
    ...text('street_address', org.street_address),
    ...text('city', org.city),
    ...text('state', org.state),
    ...text('postal_code', org.postal_code),
    ...text('short_description', org.short_description),
  ];
}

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

function failure(status: number, json: Json, retryAfter: number | null): EnrichmentError {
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

/** The real Apollo client: GET organizations/enrich with the key in `x-api-key`; one credit a match. */
export function createApolloProvider(
  config: ApolloConfig,
  fetcher: typeof fetch = fetch,
): EnrichmentProvider {
  return {
    id: 'apollo',
    unitsPerLookup: 1,
    requires: 'a company name',
    sent: (query) => (query.name ? apolloParams(query) : {}),
    async lookupCompany(query) {
      const url = `${config.baseUrl}${PATH}?${new URLSearchParams(apolloParams(query)).toString()}`;
      const headers = { 'x-api-key': config.apiKey, 'Cache-Control': 'no-cache' };
      const reply = await getJson(fetcher, url, headers, WHO, config);
      if (reply.status === 404) {
        return { match: false, facts: [], units: 0, code: null };
      }
      if (reply.status < 200 || reply.status >= 300) {
        throw failure(reply.status, reply.json, reply.retryAfter);
      }
      const org = reply.json.organization;
      if (org === null || typeof org !== 'object') {
        return { match: false, facts: [], units: 0, code: null };
      }
      const found = org as Json;
      // Apollo charges for any company it returns, so the unit is counted even when it is not kept.
      if (query.domain === null && !sameCityAndState(query, found)) {
        return { match: false, facts: [], units: 1, code: null, note: ELSEWHERE };
      }
      const facts = organizationFacts(found);
      return { match: facts.length > 0, facts, units: 1, code: null };
    },
  };
}
