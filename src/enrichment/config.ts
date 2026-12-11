import { APOLLO_URL, createApolloProvider } from './apollo.ts';
import { originOf } from './http.ts';
import { createMappedProvider, mappingReady } from './mapped.ts';
import type { VendorMap } from './mapped.ts';
import { RELPRO_MAP } from './relpro-map.ts';
import { PROVIDER_IDS, PROVIDER_LABELS } from './types.ts';
import type { EnrichmentProvider, ProviderId } from './types.ts';
import { createIndustryLookup, industryMappingReady } from './viq-industry.ts';
import { VIQ_INDUSTRY_MAP, VIQ_MAP } from './viq-map.ts';

type Env = Record<string, string | undefined>;

/** What pages may say about a provider. It never holds the key. */
export type ProviderInfo = {
  id: ProviderId;
  enabled: boolean;
  keyPresent: boolean;
  /** `ready`, `awaiting` the vendor's documentation, or `fake` in demo mode. */
  mapping: 'ready' | 'awaiting' | 'fake' | 'built in';
  /** Units a month; 0 means no cap. */
  monthlyCap: number;
  retainDays: number;
};

export type ProviderRuntime = { info: ProviderInfo; client: EnrichmentProvider | null };
export type EnrichmentRuntime = {
  providers: Record<ProviderId, ProviderRuntime>;
  /** Milliseconds between the companies of a bulk run; 1000 when not set. */
  pauseMs?: number;
};

const DEFAULT_RETAIN_DAYS = 365;
const DEFAULT_CAPS: Record<ProviderId, number> = { apollo: 500, relpro: 0, viq: 0 };
const PREFIX: Record<ProviderId, string> = { apollo: 'APOLLO', relpro: 'RELPRO', viq: 'VIQ' };
const MAPS: Partial<Record<ProviderId, VendorMap>> = { relpro: RELPRO_MAP, viq: VIQ_MAP };

function wholeNumber(env: Env, name: string, fallback: number, minimum: number): number {
  const raw = env[name]?.trim();
  if (!raw) {
    return fallback;
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < minimum) {
    throw new Error(`${name} must be a whole number of at least ${minimum}`);
  }
  return value;
}

/** Vertical IQ needs both its company map and its industry map; RelPro only the first. */
function mapsReady(id: ProviderId, map: VendorMap): boolean {
  return mappingReady(map) && (id !== 'viq' || industryMappingReady(VIQ_INDUSTRY_MAP));
}

function infoFor(id: ProviderId, env: Env): ProviderInfo {
  const prefix = `CRM_${PREFIX[id]}`;
  const map = MAPS[id];
  const needsAddress = map !== undefined;
  const key = env[`${prefix}_API_KEY`]?.trim() ?? '';
  const address = env[`${prefix}_BASE_URL`]?.trim() ?? '';
  return {
    id,
    enabled: env[prefix] === '1',
    keyPresent: key !== '' && (!needsAddress || address !== ''),
    mapping: map ? (mapsReady(id, map) ? 'ready' : 'awaiting') : 'built in',
    monthlyCap: wholeNumber(env, `${prefix}_MONTHLY_CAP`, DEFAULT_CAPS[id], 0),
    retainDays: wholeNumber(env, `${prefix}_RETAIN_DAYS`, DEFAULT_RETAIN_DAYS, 1),
  };
}

function clientFor(info: ProviderInfo, env: Env, fetcher: typeof fetch): EnrichmentProvider {
  const prefix = `CRM_${PREFIX[info.id]}`;
  const apiKey = env[`${prefix}_API_KEY`]?.trim() ?? '';
  const map = MAPS[info.id];
  if (!map) {
    return createApolloProvider({ apiKey, baseUrl: APOLLO_URL }, fetcher);
  }
  const baseUrl = originOf(env[`${prefix}_BASE_URL`]?.trim() ?? '', `${prefix}_BASE_URL`);
  const requires = info.id === 'viq' ? 'a NAICS code' : 'a company name';
  const mapped = createMappedProvider(info.id, map, requires, { apiKey, baseUrl }, fetcher);
  if (info.id !== 'viq') {
    return mapped;
  }
  const header = map.keyHeader ?? '';
  const industry = createIndustryLookup(VIQ_INDUSTRY_MAP, header, { apiKey, baseUrl }, fetcher);
  return { ...mapped, ...industry };
}

function checkOn(info: ProviderInfo, label: string): void {
  const prefix = `CRM_${PREFIX[info.id]}`;
  if (info.mapping === 'awaiting') {
    throw new Error(
      `${prefix}=1 is set, but the ${label} field mapping (src/enrichment/${info.id}-map.ts) is still waiting for the vendor's documentation. Leave ${prefix} off until it is filled in.`,
    );
  }
  if (!info.keyPresent) {
    throw new Error(`${prefix}=1 requires ${prefix}_API_KEY`);
  }
}

/**
 * The providers the server talks to, read once at startup. A provider that is switched on without
 * its key, or while its vendor mapping is still a placeholder, stops the server with a sentence.
 */
export function loadEnrichmentRuntime(env: Env, fetcher: typeof fetch = fetch): EnrichmentRuntime {
  const entries = PROVIDER_IDS.map((id): [ProviderId, ProviderRuntime] => {
    const info = infoFor(id, env);
    if (info.enabled) {
      checkOn(info, PROVIDER_LABELS[id]);
    }
    return [id, { info, client: info.enabled ? clientFor(info, env, fetcher) : null }];
  });
  return { providers: Object.fromEntries(entries) as Record<ProviderId, ProviderRuntime> };
}

let current: EnrichmentRuntime | null = null;

/** The server and the app tell the pages and commands which providers are on. */
export function useEnrichment(runtime: EnrichmentRuntime | null): void {
  current = runtime;
}

export function currentEnrichment(): EnrichmentRuntime | null {
  return current;
}

/** The retention of each provider in days, whether it is on or not. */
export function retentionOf(runtime: EnrichmentRuntime): Record<ProviderId, number> {
  const days = (id: ProviderId) => runtime.providers[id].info.retainDays;
  return { apollo: days('apollo'), relpro: days('relpro'), viq: days('viq') };
}

/** One startup line: what is on. No key and no address is logged. */
export function enrichmentStartupLine(runtime: EnrichmentRuntime): string {
  const states = PROVIDER_IDS.map((id) => {
    const { info } = runtime.providers[id];
    return `${PROVIDER_LABELS[id]} ${info.enabled ? 'on' : 'off'}`;
  });
  return `Enrichment: ${states.join(', ')}`;
}
