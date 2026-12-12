export const PROVIDER_IDS = ['apollo', 'relpro', 'viq'] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];

export const PROVIDER_LABELS: Record<ProviderId, string> = {
  apollo: 'Apollo',
  relpro: 'RelPro',
  viq: 'Vertical IQ',
};

/** What a provider is told about a company: business identifiers only, never member or deal data. */
export type CompanyQuery = {
  name: string;
  domain: string | null;
  city: string | null;
  state: string | null;
  naics: string | null;
};

/** One value from a provider: exactly one of `text`, `cents` or `int` is set. */
export type FactValue = { field: string; text?: string; cents?: number; int?: number };

export type LookupResult = {
  match: boolean;
  facts: FactValue[];
  /** Credits or units the provider charged. */
  units: number;
  /** The provider's own error code, when it gave a plain one. */
  code: string | null;
  /** A plain sentence for the log instead of "No match found.", when the provider has one. */
  note?: string;
};

export const OUTLOOKS = ['growing', 'stable', 'declining'] as const;
export type Outlook = (typeof OUTLOOKS)[number];

/** What an industry lookup brings back: the outlook, the vendor's own talking points (as written), a profile. */
export type IndustryResult = {
  match: boolean;
  outlook: Outlook | null;
  title: string;
  ref: string;
  points: string[];
  units: number;
  code: string | null;
};

/** One person Apollo's free search found: no email or phone, and the last name is obfuscated. */
export type PersonHit = { id: string; title: string; hasEmail: boolean };

/** What a people match brings back, already cut to the fields the CRM keeps. */
export type PersonFound = {
  apolloId: string;
  firstName: string;
  lastName: string;
  title: string;
  /** The work email, only when Apollo verified it; otherwise null. */
  email: string | null;
  linkedinUrl: string;
  city: string;
  state: string;
};

/** Apollo people: a free search by organization id, then one match by person id for the work email. */
export type PeopleLookup = {
  /** What a search sends, for the log: the organization id only. */
  searchSent: (organizationId: string) => Record<string, string>;
  search: (organizationId: string) => Promise<PersonHit[]>;
  /** One credit when Apollo has the person; `person` is null when it has not. */
  match: (personId: string) => Promise<{ person: PersonFound | null; units: number }>;
};

/** A company lookup, and for Vertical IQ an industry lookup, for Apollo people. */
export type EnrichmentProvider = {
  id: ProviderId;
  /** Units a lookup is reserved at before it is made; the monthly cap is checked with this amount. */
  unitsPerLookup: number;
  /** What the lookup needs, in words, for a company that lacks it ("a website domain or a name"). */
  requires: string;
  /** Exactly the fields a lookup of this company sends; empty when it has too little to look up. */
  sent: (query: CompanyQuery) => Record<string, string>;
  lookupCompany: (query: CompanyQuery) => Promise<LookupResult>;
  /** Industry lookups (Vertical IQ only): exactly what leaves the credit union, which is the NAICS code. */
  industrySent?: (naics: string) => Record<string, string>;
  industry?: (naics: string) => Promise<IndustryResult>;
  /** Apollo only. */
  people?: PeopleLookup;
};

export type ErrorKind = 'failed' | 'rate_limited' | 'refused';

/** A provider that refuses the key (401 or 403) is left alone for a day, as a rate limit pauses it. */
export const REFUSED_PAUSE_SECONDS = 86_400;

/** A failure told as one fixed sentence. It never carries the key or any part of a response. */
export class EnrichmentError extends Error {
  readonly kind: ErrorKind;
  readonly code: string | null;
  readonly retryAfterSeconds: number | null;

  constructor(
    message: string,
    options: { kind?: ErrorKind; code?: string | null; retryAfterSeconds?: number | null } = {},
  ) {
    super(message);
    this.kind = options.kind ?? 'failed';
    this.code = options.code ?? null;
    const pause = this.kind === 'refused' ? REFUSED_PAUSE_SECONDS : null;
    this.retryAfterSeconds = options.retryAfterSeconds ?? pause;
  }
}
