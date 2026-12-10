import { normalizeEmail, isEmail } from '../domain/normalize.ts';
import { parseDollars, parsePercent } from '../money.ts';

export const KINDS = ['companies', 'contacts', 'memberships', 'deals', 'loans'] as const;
export type Kind = (typeof KINDS)[number];
export const SYSTEMS = ['hubspot', 'core'] as const;
export type System = (typeof SYSTEMS)[number];

/** Raised for a cell that cannot be read; the row becomes an error row. */
export class CellError extends Error {}

type Parser = (text: string) => unknown;

const text: Parser = (value) => value;

const email: Parser = (value) => {
  if (!isEmail(value)) {
    throw new CellError(`"${value}" is not an email address`);
  }
  return normalizeEmail(value);
};

const cents: Parser = (value) => {
  const result = parseDollars(value.replace(/\s/g, ''));
  if (Number.isNaN(result)) {
    throw new CellError(`"${value}" is not a dollar amount`);
  }
  return result;
};

const count: Parser = (value) => {
  const result = Number(value.replace(/,/g, ''));
  if (!Number.isInteger(result) || result < 0) {
    throw new CellError(`"${value}" is not a whole number`);
  }
  return result;
};

const basisPoints: Parser = (value) => {
  const result = parsePercent(value.replace(/[%\s]/g, ''));
  if (Number.isNaN(result)) {
    throw new CellError(`"${value}" is not a rate`);
  }
  return result;
};

/** YYYY-MM-DD, a timestamp that starts with one, or M/D/YYYY. */
const date: Parser = (value) => {
  const iso = /^(\d{4}-\d{2}-\d{2})(?:[T ].*)?$/.exec(value);
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value);
  const result = iso
    ? iso[1]
    : us
      ? `${us[3]}-${(us[1] ?? '').padStart(2, '0')}-${(us[2] ?? '').padStart(2, '0')}`
      : '';
  const real = result !== '' && new Date(result).toISOString().slice(0, 10) === result;
  if (!real) {
    throw new CellError(`"${value}" is not a date`);
  }
  return result;
};

export const parseDateCell: Parser = date;

const list: Parser = (value) =>
  value
    .split(/[;,]/)
    .map((part) => part.trim())
    .filter(Boolean);

type Column = { header: string; field: string; parse: Parser; required?: boolean };

export type Mapping = {
  system: System;
  recordType: string;
  /** The column that identifies a row in its source system. */
  keyHeader: string;
  columns: Column[];
};

const required = true;

/** One table per kind: the source column, the field it fills and how its text is read. */
export const MAPPINGS: Record<Kind, Mapping> = {
  companies: {
    system: 'hubspot',
    recordType: 'company',
    keyHeader: 'Record ID',
    columns: [
      { header: 'Company name', field: 'legalName', parse: text, required },
      { header: 'Domain', field: 'website', parse: text },
      { header: 'Phone', field: 'phone', parse: text },
      { header: 'City', field: 'city', parse: text },
      { header: 'State', field: 'state', parse: text },
      { header: 'Postal code', field: 'postalCode', parse: text },
      { header: 'Industry', field: 'industry', parse: text },
      { header: 'Annual revenue', field: 'annualRevenueCents', parse: cents },
      { header: 'Number of employees', field: 'employeeCount', parse: count },
      { header: 'Company owner email', field: 'ownerEmail', parse: text },
    ],
  },
  contacts: {
    system: 'hubspot',
    recordType: 'contact',
    keyHeader: 'Record ID',
    columns: [
      { header: 'First name', field: 'firstName', parse: text },
      { header: 'Last name', field: 'lastName', parse: text },
      { header: 'Email', field: 'email', parse: email },
      { header: 'Phone', field: 'phone', parse: text },
      { header: 'Job title', field: 'title', parse: text },
      { header: 'Associated company record ID', field: 'companySourceKey', parse: text },
    ],
  },
  deals: {
    system: 'hubspot',
    recordType: 'deal',
    keyHeader: 'Record ID',
    columns: [
      { header: 'Deal name', field: 'name', parse: text },
      { header: 'Pipeline', field: 'pipelineName', parse: text, required },
      { header: 'Deal stage', field: 'stageName', parse: text, required },
      { header: 'Amount', field: 'amountCents', parse: cents },
      { header: 'Close date', field: 'closeDate', parse: date },
      { header: 'Associated company record ID', field: 'companySourceKey', parse: text, required },
      { header: 'Associated contact record IDs', field: 'contactSourceKeys', parse: list },
      { header: 'Deal owner email', field: 'ownerEmail', parse: text },
      { header: 'Product', field: 'productText', parse: text },
      { header: 'Closed lost reason', field: 'lostReasonText', parse: text },
      { header: 'Contact association labels', field: 'contactLabels', parse: list },
      { header: 'Referral source', field: 'referralSourceText', parse: text },
      { header: 'Interest rate', field: 'rateBasisPoints', parse: basisPoints },
      { header: 'Term (months)', field: 'termMonths', parse: count },
      { header: 'Amortization (months)', field: 'amortizationMonths', parse: count },
      { header: 'Purpose', field: 'purpose', parse: text },
      { header: 'Collateral', field: 'collateral', parse: text },
      { header: 'Property address', field: 'propertyAddress', parse: text },
      { header: 'Next step', field: 'nextStep', parse: text },
      { header: 'Next step date', field: 'nextStepOn', parse: date },
    ],
  },
  memberships: {
    system: 'core',
    recordType: 'membership',
    keyHeader: 'member_number',
    columns: [
      { header: 'holder_type', field: 'holderType', parse: text, required },
      { header: 'holder_name', field: 'holderName', parse: text, required },
      { header: 'opened_on', field: 'openedOn', parse: date, required },
      { header: 'closed_on', field: 'closedOn', parse: date },
      { header: 'branch_code', field: 'branchName', parse: text },
    ],
  },
  loans: {
    system: 'core',
    recordType: 'loan',
    keyHeader: 'loan_number',
    columns: [
      { header: 'borrower_member_number', field: 'borrowerMemberNumber', parse: text },
      { header: 'borrower_name', field: 'borrowerName', parse: text },
      { header: 'original_amount', field: 'originalAmountCents', parse: cents, required },
      { header: 'balance', field: 'balanceCents', parse: cents },
      { header: 'rate', field: 'rateBasisPoints', parse: basisPoints },
      { header: 'maturity', field: 'maturityOn', parse: date },
      { header: 'status', field: 'status', parse: text, required },
      { header: 'closed_on', field: 'closedOn', parse: date },
      { header: 'officer_email', field: 'officerEmail', parse: email },
      { header: 'product', field: 'productText', parse: text },
    ],
  },
};

/** Headers that look like Social Security, tax ID, account or routing numbers are never read. */
const SENSITIVE_HEADER =
  /ssn|social security|(^|[^a-z])tin([^a-z]|$)|tax[\s_-]*id|account[\s_-]*(number|no)|routing/i;

export function isSensitiveHeader(header: string): boolean {
  return SENSITIVE_HEADER.test(header);
}

export type MappedRow = { key: string; values: Record<string, unknown> };

/** Reads one CSV row through its kind's mapping. Throws CellError with a plain message. */
export function mapRow(mapping: Mapping, cells: Record<string, string>): MappedRow {
  const key = (cells[mapping.keyHeader] ?? '').trim();
  if (!key) {
    throw new CellError(`Missing ${mapping.keyHeader}`);
  }
  const values: Record<string, unknown> = {};
  for (const column of mapping.columns) {
    const cell = (cells[column.header] ?? '').trim();
    if (cell === '') {
      if (column.required) {
        throw new CellError(`Missing ${column.header}`);
      }
      values[column.field] = null;
    } else {
      values[column.field] = column.parse(cell);
    }
  }
  return { key, values };
}
