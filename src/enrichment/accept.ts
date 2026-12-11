import { companyFields } from '../commands/directory.ts';
import { AppError } from '../errors.ts';
import { PROFILE_FIELDS, STATES, domainOf, stateCode } from './fields.ts';

export type Suggested = string | number;
export type Columns = Record<string, string | number | null>;

/** What the panel says when a provider value would be refused. */
export const DOES_NOT_FIT = "This value doesn't fit the company field";

/** The `companyFields` schema (the one `company.update` uses) behind each company column. */
const SCHEMA_OF: Record<string, keyof typeof companyFields> = {
  website: 'website',
  phone: 'phone',
  industry: 'industry',
  naics_code: 'naicsCode',
  employee_count: 'employeeCount',
  annual_revenue_cents: 'annualRevenueCents',
  founded_year: 'foundedYear',
  street: 'street',
  city: 'city',
  state: 'state',
  postal_code: 'postalCode',
};

function refuse(message: string): never {
  throw new AppError(400, message);
}

function firstNaics(value: Suggested): string {
  const code = String(value).split(',')[0]?.trim() ?? '';
  return /^\d{2,6}$/.test(code)
    ? code
    : refuse('That value is not a NAICS code the company can hold.');
}

function webAddress(value: Suggested): string {
  const text = String(value).trim();
  try {
    const url = new URL(text);
    if (url.protocol === 'http:' || url.protocol === 'https:') {
      return text;
    }
  } catch {
    // Not an address at all: refused below.
  }
  return refuse('That value is not a web address (http or https) the company can hold.');
}

function usState(value: Suggested): string {
  const code = stateCode(String(value)).toUpperCase();
  return STATES.some(([known]) => known === code)
    ? code
    : refuse('That value is not a US state the company can hold.');
}

/** The value in the shape the company field wants, or a refusal that says why. */
function shaped(field: string, value: Suggested): Suggested {
  switch (field) {
    case 'naics_codes':
      return firstNaics(value);
    case 'website_url':
      return webAddress(value);
    case 'state':
      return usState(value);
    default:
      return value;
  }
}

function checked(column: string, field: string, value: Suggested): string | number | null {
  const key = SCHEMA_OF[column];
  const parsed = key ? companyFields[key].safeParse(value) : undefined;
  if (parsed && !parsed.success) {
    return refuse(
      field === 'founded_year'
        ? 'The founded year must be between 1600 and 2200.'
        : "That value doesn't fit the company field.",
    );
  }
  return parsed ? (parsed.data as string | number | null) : (value as string | number);
}

/**
 * The company columns a provider value is copied into, written through the same field schemas
 * `company.update` uses. Refuses with a plain 400 sentence when the value would not fit.
 */
export function acceptedColumns(field: string, value: Suggested): Columns {
  const column = PROFILE_FIELDS[field]?.column;
  if (!column) {
    return refuse('That value cannot be copied into the company record.');
  }
  const columns: Columns = { [column]: checked(column, field, shaped(field, value)) };
  if (field === 'website_url') {
    columns.website_domain = domainOf(String(value));
  }
  return columns;
}

/** True when accepting this value would be refused. */
export function wouldBeRefused(field: string, value: Suggested): boolean {
  try {
    acceptedColumns(field, value);
    return false;
  } catch (error) {
    if (error instanceof AppError) {
      return true;
    }
    throw error;
  }
}
