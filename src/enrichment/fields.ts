/**
 * The facts a provider may give about a company, with the company field each can be accepted into.
 * `column` names a `companies` column; a fact without one is shown but never copied.
 */
export type FieldKind = 'text' | 'int' | 'cents';
export type ProfileField = { label: string; kind: FieldKind; column?: string; max?: number };

export const PROFILE_FIELDS: Record<string, ProfileField> = {
  name: { label: 'Name', kind: 'text' },
  website_url: { label: 'Website', kind: 'text', column: 'website', max: 200 },
  linkedin_url: { label: 'LinkedIn', kind: 'text' },
  phone: { label: 'Phone', kind: 'text', column: 'phone', max: 40 },
  industry: { label: 'Industry', kind: 'text', column: 'industry', max: 120 },
  naics_codes: { label: 'NAICS codes', kind: 'text', column: 'naics_code', max: 10 },
  sic_codes: { label: 'SIC codes', kind: 'text' },
  keywords: { label: 'Keywords', kind: 'text' },
  estimated_num_employees: { label: 'Employees', kind: 'int', column: 'employee_count' },
  annual_revenue: { label: 'Annual revenue', kind: 'cents', column: 'annual_revenue_cents' },
  founded_year: { label: 'Founded', kind: 'int', column: 'founded_year' },
  street_address: { label: 'Street', kind: 'text', column: 'street', max: 200 },
  city: { label: 'City', kind: 'text', column: 'city', max: 100 },
  state: { label: 'State', kind: 'text', column: 'state', max: 40 },
  postal_code: { label: 'Postal code', kind: 'text', column: 'postal_code', max: 20 },
  short_description: { label: 'Description', kind: 'text' },
  organization_id: { label: 'Apollo organization ID', kind: 'text' },
  industry_profile_ref: { label: 'Industry profile', kind: 'text' },
};

/** The order the panel lists fields in. */
export const FIELD_ORDER = Object.keys(PROFILE_FIELDS);

const SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;
const DIGITS = /\d/g;
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

/** A host of two or more labels with an alphabetic top level, whose name is not mostly digits. */
function isCompanyHost(host: string): boolean {
  const labels = host.split('.');
  const topLevel = labels.at(-1) ?? '';
  if (labels.length < 2 || !/^[a-z]{2,24}$/.test(topLevel) || IPV4.test(host)) {
    return false;
  }
  if (!labels.every((label) => /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(label))) {
    return false;
  }
  const name = labels.slice(0, -1).join('').replaceAll('-', '');
  return (name.match(DIGITS)?.length ?? 0) * 2 <= name.length;
}

/**
 * The bare domain of a web address: the host only, without "www.", port, path, query or a trailing
 * dot. Null when it is not a company domain: it carries a username or password, is an IP address, has
 * no alphabetic top level of 2 to 24 letters, or is mostly digits.
 */
export function domainOf(address: string | null | undefined): string | null {
  const text = (address ?? '').trim();
  if (!text || [...text].some((char) => char < ' ' || char === '\u007f')) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(SCHEME.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
  if (url.username || url.password || !/^https?:$/.test(url.protocol)) {
    return null;
  }
  const host = url.hostname
    .toLowerCase()
    .replace(/^www\./, '')
    .replace(/\.$/, '');
  return isCompanyHost(host) ? host : null;
}

/** The range a number from a provider must lie in, in the stored unit; outside it the value is dropped. */
export const NUMBER_RANGES: Record<string, readonly [min: number, max: number]> = {
  estimated_num_employees: [0, 10_000_000],
  founded_year: [1600, 2200],
  annual_revenue: [0, 10 ** 15],
};

export function withinRange(field: string, value: number): boolean {
  const range = NUMBER_RANGES[field];
  return !range || (value >= range[0] && value <= range[1]);
}

/** US states and the District of Columbia: the two-letter code and the full name. */
export const STATES: readonly (readonly [code: string, name: string])[] = (
  'AL Alabama,AK Alaska,AZ Arizona,AR Arkansas,CA California,CO Colorado,CT Connecticut,' +
  'DE Delaware,DC District of Columbia,FL Florida,GA Georgia,HI Hawaii,ID Idaho,IL Illinois,' +
  'IN Indiana,IA Iowa,KS Kansas,KY Kentucky,LA Louisiana,ME Maine,MD Maryland,' +
  'MA Massachusetts,MI Michigan,MN Minnesota,MS Mississippi,MO Missouri,MT Montana,' +
  'NE Nebraska,NV Nevada,NH New Hampshire,NJ New Jersey,NM New Mexico,NY New York,' +
  'NC North Carolina,ND North Dakota,OH Ohio,OK Oklahoma,OR Oregon,PA Pennsylvania,' +
  'RI Rhode Island,SC South Carolina,SD South Dakota,TN Tennessee,TX Texas,UT Utah,' +
  'VT Vermont,VA Virginia,WA Washington,WV West Virginia,WI Wisconsin,WY Wyoming'
)
  .split(',')
  .map((pair) => [pair.slice(0, 2), pair.slice(3)] as const);

/** "Ohio" and "oh" are both "OH"; text that is no US state is returned as typed (trimmed, lower case). */
export function stateCode(state: string): string {
  const text = state.trim().toLowerCase();
  const found = STATES.find(
    ([code, name]) => code.toLowerCase() === text || name.toLowerCase() === text,
  );
  return found ? found[0] : text;
}
