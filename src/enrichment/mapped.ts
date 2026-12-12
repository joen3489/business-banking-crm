import { PROFILE_FIELDS, withinRange } from './fields.ts';
import { getJson } from './http.ts';
import type { HttpLimits } from './http.ts';
import { EnrichmentError } from './types.ts';
import type { CompanyQuery, EnrichmentProvider, FactValue, ProviderId } from './types.ts';

/**
 * Everything the CRM must know about a vendor's API that only the vendor's documentation can say.
 * RelPro and Vertical IQ keep theirs in `relpro-map.ts` and `viq-map.ts`; while any entry is null
 * the map is a placeholder and the provider cannot be turned on.
 */
export type VendorMap = {
  vendor: string;
  /** The vendor's documented request: the path under the base address and the key's header. */
  path: string | null;
  keyHeader: string | null;
  /** Query parameter names for each thing the CRM may send; a null name is not sent. */
  params: Record<keyof CompanyQuery, string | null>;
  /** Where the company is in the answer, as dot-separated keys (empty for the root). */
  resultPath: string | null;
  /** Our field name to the vendor's field name inside the company. */
  fields: Record<string, string> | null;
  unitsPerLookup: number | null;
};

export type MappedConfig = { apiKey: string; baseUrl: string } & HttpLimits;

export function mappingReady(map: VendorMap): boolean {
  return (
    map.path !== null &&
    map.keyHeader !== null &&
    map.resultPath !== null &&
    map.fields !== null &&
    map.unitsPerLookup !== null &&
    Object.values(map.params).some((name) => name !== null)
  );
}

type Json = Record<string, unknown>;

export function dig(root: unknown, path: string): unknown {
  return path
    .split('.')
    .filter(Boolean)
    .reduce<unknown>(
      (value, key) =>
        value !== null && typeof value === 'object' ? (value as Json)[key] : undefined,
      root,
    );
}

function numeric(value: unknown): number | null {
  const number = typeof value === 'string' ? Number(value) : value;
  return typeof number === 'number' && Number.isFinite(number) && number >= 0 ? number : null;
}

function numberFact(field: string, kind: string | undefined, number: number): FactValue[] {
  if (kind === 'int') {
    return Number.isInteger(number) && withinRange(field, number) ? [{ field, int: number }] : [];
  }
  const cents = Math.round(number * 100);
  return kind === 'cents' && withinRange(field, cents) ? [{ field, cents }] : [];
}

function factOf(field: string, value: unknown): FactValue[] {
  const kind = PROFILE_FIELDS[field]?.kind;
  if (kind === 'text') {
    return typeof value === 'string' && value.trim()
      ? [{ field, text: value.trim().slice(0, 1000) }]
      : [];
  }
  const number = numeric(value);
  return number === null ? [] : numberFact(field, kind, number);
}

function sentBy(map: VendorMap, query: CompanyQuery): Record<string, string> {
  const sent: Record<string, string> = {};
  for (const [key, name] of Object.entries(map.params)) {
    const value = query[key as keyof CompanyQuery];
    if (name && value) {
      sent[name] = value;
    }
  }
  return sent;
}

function refusal(vendor: string, status: number, retryAfter: number | null): EnrichmentError {
  const limited = status === 429;
  const refused = status === 401 || status === 403;
  return new EnrichmentError(`${vendor} answered with status ${status}.`, {
    kind: limited ? 'rate_limited' : refused ? 'refused' : 'failed',
    retryAfterSeconds: limited ? (retryAfter ?? 60) : null,
  });
}

/** A thin adapter: the request and the answer's shape come only from the vendor's map. */
export function createMappedProvider(
  id: ProviderId,
  map: VendorMap,
  requires: string,
  config: MappedConfig,
  fetcher: typeof fetch = fetch,
): EnrichmentProvider {
  return {
    id,
    unitsPerLookup: map.unitsPerLookup ?? 1,
    requires,
    sent: (query) => sentBy(map, query),
    async lookupCompany(query) {
      const url = `${config.baseUrl}${map.path}?${new URLSearchParams(sentBy(map, query)).toString()}`;
      const headers = { [map.keyHeader ?? '']: config.apiKey };
      const reply = await getJson(fetcher, url, headers, map.vendor, config);
      if (reply.status === 404) {
        return { match: false, facts: [], units: 0, code: null };
      }
      if (reply.status < 200 || reply.status >= 300) {
        throw refusal(map.vendor, reply.status, reply.retryAfter);
      }
      const found = dig(reply.json, map.resultPath ?? '');
      const facts = Object.entries(map.fields ?? {}).flatMap(([field, name]) =>
        factOf(field, dig(found, name)),
      );
      const match = facts.length > 0;
      return { match, facts, units: match ? (map.unitsPerLookup ?? 0) : 0, code: null };
    },
  };
}
