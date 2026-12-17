/** The fields a person may choose between when two records merge. Each key may cover several columns. */
export type MergeField = {
  key: string;
  label: string;
  columns: readonly string[];
  /** The column holds a user or branch id, shown by name. */
  ref?: 'user' | 'branch';
  /** Index in `columns` of the one to show. Defaults to the first. */
  shown?: number;
};

export const COMPANY_FIELDS: readonly MergeField[] = [
  { key: 'name', label: 'Legal name', columns: ['legal_name', 'name_normalized'] },
  { key: 'dba', label: 'Doing business as', columns: ['dba_name'] },
  { key: 'entity', label: 'Entity type', columns: ['entity_type'] },
  { key: 'naics', label: 'NAICS code', columns: ['naics_code'] },
  { key: 'industry', label: 'Industry', columns: ['industry'] },
  { key: 'revenue', label: 'Annual revenue (cents)', columns: ['annual_revenue_cents'] },
  { key: 'employees', label: 'Employees', columns: ['employee_count'] },
  { key: 'website', label: 'Website', columns: ['website', 'website_domain'] },
  { key: 'phone', label: 'Phone', columns: ['phone'] },
  { key: 'street', label: 'Street', columns: ['street'] },
  { key: 'city', label: 'City', columns: ['city'] },
  { key: 'state', label: 'State', columns: ['state'] },
  { key: 'postal', label: 'Postal code', columns: ['postal_code'] },
  { key: 'owner', label: 'Owner', columns: ['owner_id'], ref: 'user' },
  { key: 'branch', label: 'Branch', columns: ['branch_id'], ref: 'branch' },
  { key: 'notes', label: 'Notes', columns: ['notes'] },
];

export const CONTACT_FIELDS: readonly MergeField[] = [
  {
    key: 'name',
    label: 'Name',
    columns: ['first_name', 'last_name', 'display_name', 'name_normalized'],
    shown: 2,
  },
  { key: 'title', label: 'Title', columns: ['title'] },
  { key: 'owner', label: 'Owner', columns: ['owner_id'], ref: 'user' },
  { key: 'city', label: 'City', columns: ['city'] },
  { key: 'state', label: 'State', columns: ['state'] },
  { key: 'linkedin', label: 'LinkedIn', columns: ['linkedin_url'] },
  { key: 'notes', label: 'Notes', columns: ['notes'] },
];

/**
 * Apollo details, and the Do not email flag, that the survivor takes from the loser when it has
 * none of its own: a merge never drops a contact's request not to be emailed.
 */
export const APOLLO_COLUMNS: readonly string[] = [
  'apollo_person_id',
  'found_by',
  'found_by_user',
  'found_lookup_id',
  'met_at',
  'met_by',
  'business_purpose',
  'purpose_by',
  'purpose_at',
  'do_not_email_at',
  'do_not_email_by',
  'do_not_email_note',
];

type Values = Record<string, unknown>;

const same = (left: unknown, right: unknown): boolean => (left ?? null) === (right ?? null);

/** Fields where the two records differ. */
export function differingFields(
  fields: readonly MergeField[],
  survivor: Values,
  loser: Values,
): MergeField[] {
  return fields.filter((field) => field.columns.some((c) => !same(survivor[c], loser[c])));
}

export const isBlank = (value: unknown): boolean =>
  value === null || value === undefined || value === '';

/** Whether the survivor's value is empty while the other record has one: the preview starts on the other's. */
export function survivorLacks(field: MergeField, survivor: Values, loser: Values): boolean {
  const first = field.columns[0] ?? '';
  return isBlank(survivor[first]) && !isBlank(loser[first]);
}

/** The columns to write on the survivor: the chosen fields from the loser, plus Apollo details it lacks. */
export function columnsToTake(
  fields: readonly MergeField[],
  chosen: readonly string[],
  survivor: Values,
  loser: Values,
  apollo: readonly string[],
): Values {
  const taken: Values = {};
  for (const field of fields.filter((each) => chosen.includes(each.key))) {
    for (const column of field.columns) {
      taken[column] = loser[column] ?? null;
    }
  }
  for (const column of apollo) {
    if (isBlank(survivor[column]) && !isBlank(loser[column])) {
      taken[column] = loser[column];
    }
  }
  return taken;
}
