/**
 * The columns a list can show, per list: a key (used in the address as `cols=` and stored on a saved
 * view), the heading, whether it is always shown (the name column) and whether it is shown when
 * nobody chose. Custom fields join as `cf_<field id>`; whether one exists is checked where the list
 * is drawn. Pages draw each key with their own cell code; nothing here reaches SQL.
 */
export const COLUMN_LISTS = ['deals', 'companies', 'contacts', 'loans'] as const;
export type ColumnList = (typeof COLUMN_LISTS)[number];

export type ColumnDef = {
  key: string;
  label: string;
  /** The name column: drawn whatever is chosen, and never offered as a checkbox. */
  always?: boolean;
  /** Drawn when the address and the view choose no columns. */
  shown: boolean;
};

const column = (key: string, label: string, shown = true): ColumnDef => ({ key, label, shown });

export const LIST_COLUMNS: Record<ColumnList, readonly ColumnDef[]> = {
  deals: [
    { key: 'name', label: 'Deal', always: true, shown: true },
    column('company', 'Company', false),
    column('stage', 'Stage'),
    column('amount', 'Amount'),
    column('owner', 'Owner'),
    column('close', 'Expected close'),
    column('weighted', 'Weighted'),
    column('next', 'Next task'),
    column('status', 'Status'),
    column('product', 'Product', false),
    column('pipeline', 'Pipeline', false),
    column('referral', 'Referral source', false),
    column('lastActivity', 'Last activity', false),
    column('rate', 'Rate', false),
    column('term', 'Term', false),
    column('nextStep', 'Next step', false),
    column('nextStepOn', 'Next step on', false),
  ],
  companies: [
    { key: 'name', label: 'Company', always: true, shown: true },
    column('lifecycle', 'Lifecycle'),
    column('owner', 'Relationship manager'),
    column('openDeals', 'Open deals'),
    column('lastContact', 'Last contact'),
    column('branch', 'Branch'),
    column('city', 'City'),
    column('tier', 'Tier'),
    column('industry', 'Industry', false),
    column('state', 'State', false),
  ],
  contacts: [
    { key: 'name', label: 'Contact', always: true, shown: true },
    column('company', 'Company'),
    column('email', 'Email'),
    column('phone', 'Phone'),
    column('owner', 'Owner'),
    column('title', 'Title', false),
  ],
  loans: [
    { key: 'loan', label: 'Loan', always: true, shown: true },
    column('borrower', 'Borrower'),
    column('product', 'Product'),
    column('balance', 'Balance'),
    column('rate', 'Rate'),
    column('maturity', 'Maturity'),
    column('officer', 'Officer'),
    column('status', 'Status'),
    column('original', 'Original amount', false),
    column('balanceAsOf', 'Balance as of', false),
  ],
};

/** The address parameter that names the chosen columns. */
export const COLUMNS_PARAM = 'cols';

/** The prefix of a custom field's column key. */
export const CUSTOM_COLUMN_PREFIX = 'cf_';

const CUSTOM_KEY = /^cf_[0-9a-f-]{36}$/;
const MOST_KEYS = 60;

export function isColumnList(name: string): name is ColumnList {
  return (COLUMN_LISTS as readonly string[]).includes(name);
}

/** Whether a key names a column this list has, or could name a custom field's. */
function knownKey(list: ColumnList, key: string): boolean {
  return CUSTOM_KEY.test(key) || LIST_COLUMNS[list].some((entry) => entry.key === key);
}

/**
 * The chosen keys from one or more `cols` values ("a,b" or repeated), unknown keys and repeats
 * left out, in the order given. An empty result means nobody chose: the list's usual columns.
 */
export function chosenKeys(list: ColumnList, values: readonly string[]): string[] {
  const keys: string[] = [];
  for (const key of values.flatMap((value) => value.split(','))) {
    const trimmed = key.trim();
    if (knownKey(list, trimmed) && !keys.includes(trimmed) && keys.length < MOST_KEYS) {
      keys.push(trimmed);
    }
  }
  return keys;
}

/** The chosen keys as one stored value, or '' when nothing is chosen. */
export function columnsText(list: ColumnList, values: readonly string[]): string {
  return chosenKeys(list, values).join(',');
}

/** The keys of the built-in columns drawn when nobody chose. */
export function shownKeys(list: ColumnList): string[] {
  return LIST_COLUMNS[list].filter((entry) => entry.shown).map((entry) => entry.key);
}
