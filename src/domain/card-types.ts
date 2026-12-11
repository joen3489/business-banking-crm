import { emailDomain, normalizeName } from './normalize.ts';

/** A phone read off a card: as printed, and what the card called it (null when it said nothing). */
export type CardPhone = { value: string; label: 'mobile' | 'work' | null };
export type CardAddress = { street: string; city: string; state: string; postalCode: string };

/** An existing company, for finding the card's company by name or by the domain of its emails. */
export type KnownCompany = { id: string; name: string; domains: readonly string[] };

/** Everything a card gave, and the text it did not use. The same input always gives the same result. */
export type ParsedCard = {
  firstName: string;
  lastName: string;
  title: string;
  company: string;
  companyId: string | null;
  emails: string[];
  phones: CardPhone[];
  website: string;
  address: CardAddress;
  note: string;
  unused: string[];
};

export function emptyCard(): ParsedCard {
  return {
    firstName: '',
    lastName: '',
    title: '',
    company: '',
    companyId: null,
    emails: [],
    phones: [],
    website: '',
    address: { street: '', city: '', state: '', postalCode: '' },
    note: '',
    unused: [],
  };
}

const FREE_MAIL = new Set([
  'gmail.com',
  'googlemail.com',
  'yahoo.com',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'aol.com',
  'icloud.com',
  'me.com',
  'msn.com',
  'comcast.net',
  'proton.me',
  'protonmail.com',
]);

const LEGAL_SUFFIX =
  /\s+(?:l\.?l\.?c\.?|inc\.?|corp\.?|co\.?|company|l\.?l\.?p\.?|pllc|p\.?c\.?)$/i;

/** A company name without its legal ending, for comparing "Cobalt Ridge Machining, Inc." to the record. */
export function companyKey(name: string): string {
  return normalizeName(name.replace(LEGAL_SUFFIX, '')).replace(LEGAL_SUFFIX, '');
}

/** The domain of a website, without scheme, `www.` or path. */
export function websiteDomain(website: string): string {
  const host = website.replace(/^[a-z]+:\/\//i, '').split(/[/?#]/)[0] ?? '';
  return host.replace(/^www\./i, '').toLowerCase();
}

function domainsOf(card: ParsedCard): string[] {
  const domains = [...card.emails.map(emailDomain), websiteDomain(card.website)];
  return domains.filter((domain) => domain !== '' && !FREE_MAIL.has(domain));
}

/** Known companies by their comparison key, built once per parse; the first of equal keys wins. */
export type CompanyIndex = ReadonlyMap<string, KnownCompany>;

export function companyIndex(known: readonly KnownCompany[]): CompanyIndex {
  const index = new Map<string, KnownCompany>();
  for (const entry of known) {
    const key = companyKey(entry.name);
    if (key !== '' && !index.has(key)) {
      index.set(key, entry);
    }
  }
  return index;
}

/** Finds the card's company among the known ones: by its printed name first, then by domain. */
export function matchCompany(
  card: ParsedCard,
  known: readonly KnownCompany[],
  index: CompanyIndex = companyIndex(known),
): ParsedCard {
  const key = companyKey(card.company);
  const byName = key ? index.get(key) : undefined;
  const domains = domainsOf(card);
  const byDomain = known.find((entry) => entry.domains.some((domain) => domains.includes(domain)));
  const found = byName ?? byDomain;
  if (!found) {
    return card;
  }
  return { ...card, companyId: found.id, company: card.company || found.name };
}
