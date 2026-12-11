/**
 * The demo's enrichment providers: no network, fictional data for the sample companies. Apollo's
 * fake is a `fetch`, so the real Apollo client runs in the demo; RelPro and Vertical IQ are
 * in-process providers, since their real APIs are not known yet. Two companies are made on purpose
 * to disagree with the CRM, for the meeting prep sheet's insights: Apollo's estimated revenue is far
 * above their deposits with us, and Vertical IQ calls their industry's outlook declining.
 */
import { createApolloProvider } from '../enrichment/apollo.ts';
import type { EnrichmentRuntime, ProviderInfo, ProviderRuntime } from '../enrichment/config.ts';
import { STATES } from '../enrichment/fields.ts';
import type {
  CompanyQuery,
  EnrichmentProvider,
  FactValue,
  IndustryResult,
  Outlook,
  ProviderId,
} from '../enrichment/types.ts';
import { demoPeopleMatch, demoPeopleSearch } from './enrichment-people.ts';
import { SEED_COMPANIES } from './seed-data.ts';

export const DEMO_APOLLO_URL = 'https://apollo.demo.test';
export const DEMO_APOLLO_KEY = 'demo-apollo-key';

const NAICS_BY_INDUSTRY: Record<string, string> = {
  'Food production': '311811',
  'Precision manufacturing': '332710',
  Healthcare: '621210',
  'Agriculture supply': '424910',
  'Trucking and logistics': '484121',
  Landscaping: '561730',
  'Metal fabrication': '332312',
  'Wholesale food': '424460',
  Printing: '323111',
  Veterinary: '541940',
  'Automotive service': '811111',
  'Senior care': '623312',
  Childcare: '624410',
  Beverage: '312120',
  Retail: '444130',
  Agriculture: '111339',
  'Cold storage': '493120',
};

/** Companies whose provider figures disagree with what the credit union holds (E3's insights). */
const MISMATCH_REVENUE_DOLLARS: Record<string, number> = {
  'Meridian Point Logistics': 52_000_000,
  'Saltmarsh Seafood Co': 41_000_000,
};
/** Vertical IQ's outlook by NAICS code, for the fake only; any other code is "stable". */
export const DEMO_VIQ_OUTLOOK: Record<string, Outlook> = {
  '484121': 'declining',
  '424460': 'declining',
  '621210': 'growing',
  '623312': 'growing',
  '541940': 'growing',
};

const SAMPLE = 'Sample text, fictional:';
/** Obviously fictional talking points per outlook, written for the demo; they are not from any vendor. */
const DEMO_VIQ_POINTS: Record<Outlook, string[]> = {
  declining: [
    `${SAMPLE} demand in this sample industry has softened for three quarters running.`,
    `${SAMPLE} owners here are watching fuel, insurance and labor costs more closely than sales.`,
    `${SAMPLE} lenders usually ask how a business would hold up if volume fell by a tenth.`,
  ],
  stable: [
    `${SAMPLE} this sample industry moves with the local economy and changes slowly.`,
    `${SAMPLE} owners here often plan equipment and vehicle purchases a year ahead.`,
  ],
  growing: [
    `${SAMPLE} this sample industry is adding customers faster than it is adding capacity.`,
    `${SAMPLE} owners here ask about financing for a second location or more staff.`,
    `${SAMPLE} hiring is the common constraint, so payroll and deposit services matter.`,
  ],
};

export function demoNaics(industry: string): string {
  return NAICS_BY_INDUSTRY[industry] ?? '541990';
}

const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '');
const stateName = (code: string) =>
  STATES.find(([abbreviation]) => abbreviation === code)?.[1] ?? code;

function organizationOf(index: number): Record<string, unknown> {
  const entry = SEED_COMPANIES[index]!;
  const revenue = MISMATCH_REVENUE_DOLLARS[entry.name] ?? Math.round(entry.revenueDollars * 1.06);
  return {
    id: `demo-org-${String(index + 1).padStart(3, '0')}`,
    name: entry.name,
    website_url: `https://www.${slug(entry.name)}.test`,
    linkedin_url: `https://www.linkedin.example/company/${slug(entry.name)}`,
    phone: `(555) 01${String(index).padStart(2, '0')}-4400`,
    industry: entry.industry.toLowerCase(),
    naics_codes: [demoNaics(entry.industry)],
    sic_codes: ['5812'],
    keywords: ['family owned', 'regional', entry.industry.toLowerCase()],
    estimated_num_employees: entry.employees + 3,
    annual_revenue: revenue,
    founded_year: 1978 + index,
    street_address: `${100 + index * 12} Commerce Way`,
    city: entry.city,
    state: stateName(entry.state),
    postal_code: `4${String(5000 + index * 37).padStart(4, '0')}`,
    short_description: `${entry.name} is a made-up ${entry.industry.toLowerCase()} business in ${entry.city}.`,
  };
}

function findOrganization(params: URLSearchParams): Record<string, unknown> | null {
  const domain = params.get('domain');
  const name = (params.get('name') ?? '').toLowerCase();
  const index = SEED_COMPANIES.findIndex((entry) =>
    domain ? `${slug(entry.name)}.test` === domain : entry.name.toLowerCase() === name,
  );
  return index < 0 ? null : organizationOf(index);
}

/** A fake Apollo: the same address and header as the real one, answering from the sample companies. */
export function demoApolloFetch(): typeof fetch {
  const respond = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    const key = new Headers(init?.headers).get('x-api-key');
    const answer = answerFor(url, init?.method ?? 'GET');
    if (!String(input).startsWith(DEMO_APOLLO_URL) || answer === null) {
      return Promise.resolve(new Response('', { status: 404 }));
    }
    if (key !== DEMO_APOLLO_KEY) {
      return Promise.resolve(Response.json({ error_code: 'INVALID_API_KEY' }, { status: 401 }));
    }
    return Promise.resolve(Response.json(answer()));
  };
  return respond as typeof fetch;
}

/** What the fake answers on each of Apollo's paths, or null for a path or method it does not know. */
function answerFor(url: URL, method: string): (() => unknown) | null {
  const params = url.searchParams;
  if (method === 'GET' && url.pathname === '/api/v1/organizations/enrich') {
    return () => ({ organization: findOrganization(params) });
  }
  if (method === 'POST' && url.pathname === '/api/v1/mixed_people/api_search') {
    return () => demoPeopleSearch(params);
  }
  if (method === 'POST' && url.pathname === '/api/v1/people/match') {
    return () => demoPeopleMatch(params);
  }
  return null;
}

function fakeProvider(
  id: ProviderId,
  requires: string,
  sent: (query: CompanyQuery) => Record<string, string>,
  facts: (query: CompanyQuery) => FactValue[],
): EnrichmentProvider {
  return {
    id,
    unitsPerLookup: 1,
    requires,
    sent,
    lookupCompany: (query) => {
      const found = facts(query);
      return Promise.resolve({
        match: found.length > 0,
        facts: found,
        units: found.length > 0 ? 1 : 0,
        code: null,
      });
    },
  };
}

function relproFacts(query: CompanyQuery): FactValue[] {
  const entry = SEED_COMPANIES.find((item) => item.name === query.name);
  if (!entry) {
    return [];
  }
  const revenue = MISMATCH_REVENUE_DOLLARS[entry.name] ?? entry.revenueDollars;
  return [
    { field: 'name', text: entry.name },
    { field: 'naics_codes', text: demoNaics(entry.industry) },
    { field: 'estimated_num_employees', int: entry.employees },
    { field: 'annual_revenue', cents: revenue * 100 },
  ];
}

function viqFacts(query: CompanyQuery): FactValue[] {
  return query.naics
    ? [{ field: 'industry_profile_ref', text: `viq-industry-${query.naics}` }]
    : [];
}

function viqIndustry(naics: string): Promise<IndustryResult> {
  const outlook = DEMO_VIQ_OUTLOOK[naics] ?? 'stable';
  return Promise.resolve({
    match: true,
    outlook,
    title: `Sample industry profile for NAICS ${naics}`,
    ref: `viq-industry-${naics}`,
    points: DEMO_VIQ_POINTS[outlook],
    units: 1,
    code: null,
  });
}

const demoInfo = (id: ProviderId, monthlyCap: number): ProviderInfo => ({
  id,
  enabled: true,
  keyPresent: true,
  mapping: 'fake',
  monthlyCap,
  retainDays: 365,
});

/** All three providers on, answering from the sample companies. Nothing leaves the machine. */
export function demoEnrichmentRuntime(): EnrichmentRuntime {
  const apollo = createApolloProvider(
    { apiKey: DEMO_APOLLO_KEY, baseUrl: DEMO_APOLLO_URL },
    demoApolloFetch(),
  );
  const relpro = fakeProvider(
    'relpro',
    'a company name',
    (query) => ({ name: query.name }),
    relproFacts,
  );
  const viq: EnrichmentProvider = {
    ...fakeProvider(
      'viq',
      'a NAICS code',
      (query): Record<string, string> => (query.naics ? { naics: query.naics } : {}),
      viqFacts,
    ),
    industrySent: (naics) => ({ naics }),
    industry: viqIndustry,
  };
  const slot = (id: ProviderId, client: EnrichmentProvider, cap: number): ProviderRuntime => ({
    info: demoInfo(id, cap),
    client,
  });
  return {
    // The demo needs no pause between the companies of a bulk run.
    pauseMs: 0,
    providers: {
      apollo: slot('apollo', apollo, 500),
      relpro: slot('relpro', relpro, 0),
      viq: slot('viq', viq, 0),
    },
  };
}
