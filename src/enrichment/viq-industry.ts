import { getJson } from './http.ts';
import { dig } from './mapped.ts';
import type { MappedConfig } from './mapped.ts';
import { EnrichmentError } from './types.ts';
import type { EnrichmentProvider, IndustryResult, Outlook } from './types.ts';
import type { IndustryMap } from './viq-map.ts';

const WHO = 'Vertical IQ';
const NONE: IndustryResult = {
  match: false,
  outlook: null,
  title: '',
  ref: '',
  points: [],
  units: 0,
  code: null,
};

export function industryMappingReady(map: IndustryMap): boolean {
  return (
    map.path !== null &&
    map.naicsParam !== null &&
    map.resultPath !== null &&
    map.fields !== null &&
    map.outlookWords !== null &&
    map.unitsPerLookup !== null
  );
}

function words(value: unknown, limit: number): string {
  return typeof value === 'string' ? value.trim().slice(0, limit) : '';
}

function outlookOf(map: IndustryMap, value: unknown): Outlook | null {
  return map.outlookWords?.[words(value, 40).toLowerCase()] ?? null;
}

function refusal(status: number, retryAfter: number | null): EnrichmentError {
  const limited = status === 429;
  const refused = status === 401 || status === 403;
  return new EnrichmentError(`${WHO} answered with status ${status}.`, {
    kind: limited ? 'rate_limited' : refused ? 'refused' : 'failed',
    retryAfterSeconds: limited ? (retryAfter ?? 60) : null,
  });
}

function pointsAt(found: unknown, name: string): string[] {
  const points = dig(found, name);
  const list = Array.isArray(points) ? points.map((item) => words(item, 400)) : [];
  return list.filter(Boolean).slice(0, 5);
}

/** Reads the industry out of the vendor's answer by the map's names; no outlook we know means no match. */
function readIndustry(map: IndustryMap, json: Record<string, unknown>): IndustryResult {
  const found = dig(json, map.resultPath ?? '');
  const names = map.fields ?? { outlook: '', title: '', ref: '', points: '' };
  const outlook = outlookOf(map, dig(found, names.outlook));
  if (outlook === null) {
    return NONE;
  }
  return {
    match: true,
    outlook,
    title: words(dig(found, names.title), 200),
    ref: words(dig(found, names.ref), 100),
    points: pointsAt(found, names.points),
    units: map.unitsPerLookup ?? 0,
    code: null,
  };
}

/** A thin adapter: the request and the answer's shape come only from the vendor's map. */
export function createIndustryLookup(
  map: IndustryMap,
  keyHeader: string,
  config: MappedConfig,
  fetcher: typeof fetch = fetch,
): Pick<EnrichmentProvider, 'industry' | 'industrySent'> {
  const sent = (naics: string) => (map.naicsParam ? { [map.naicsParam]: naics } : {});
  return {
    industrySent: sent,
    async industry(naics) {
      const url = `${config.baseUrl}${map.path}?${new URLSearchParams(sent(naics)).toString()}`;
      const reply = await getJson(fetcher, url, { [keyHeader]: config.apiKey }, WHO, config);
      if (reply.status === 404) {
        return NONE;
      }
      if (reply.status < 200 || reply.status >= 300) {
        throw refusal(reply.status, reply.retryAfter);
      }
      return readIndustry(map, reply.json);
    },
  };
}
