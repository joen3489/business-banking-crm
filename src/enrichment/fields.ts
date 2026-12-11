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

/** The bare domain of a web address: no scheme, "www.", port or path; null when it is not a domain. */
export function domainOf(address: string | null | undefined): string | null {
  const text = (address ?? '').trim().toLowerCase();
  const host = text
    .replace(/^[a-z]+:\/\//, '')
    .replace(/^www\./, '')
    .split(/[/?#:]/)[0];
  return host && /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) ? host : null;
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
