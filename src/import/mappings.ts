import {
  CellError,
  basisPoints,
  cents,
  count,
  createdAt,
  date,
  email,
  isEmptyMarker,
} from './cells.ts';
import { list, state, text } from './cells.ts';
import type { Parser } from './cells.ts';
import { HISTORY_MAPPINGS } from './history-mappings.ts';

export { CellError } from './cells.ts';
/** A date cell on its own, for readers outside the mappings. */
export const parseDateCell = (value: string) => date(value, () => undefined);

export const KINDS = [
  'companies',
  'contacts',
  'memberships',
  'deals',
  'loans',
  'activities',
  'tasks',
] as const;
export type Kind = (typeof KINDS)[number];
export const SYSTEMS = ['hubspot', 'core'] as const;
export type System = (typeof SYSTEMS)[number];

export type Column = { header: string; field: string; parse: Parser; required?: boolean };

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
      { header: 'State', field: 'state', parse: state },
      { header: 'Postal code', field: 'postalCode', parse: text },
      { header: 'Industry', field: 'industry', parse: text },
      { header: 'Annual revenue', field: 'annualRevenueCents', parse: cents },
      { header: 'Number of employees', field: 'employeeCount', parse: count },
      { header: 'Company owner email', field: 'ownerEmail', parse: text },
      { header: 'Create Date', field: 'createdAt', parse: createdAt },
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
      { header: 'Contact owner email', field: 'ownerEmail', parse: text },
      { header: 'Create Date', field: 'createdAt', parse: createdAt },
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
      { header: 'Create Date', field: 'createdAt', parse: createdAt },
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
  ...HISTORY_MAPPINGS,
};

/** Headers that look like Social Security, tax ID, account or routing numbers are never read. */
const SENSITIVE_HEADER =
  /ssn|social security|(^|[^a-z])tin([^a-z]|$)|tax[\s_-]*id|account[\s_-]*(number|no)|routing/i;

export function isSensitiveHeader(header: string): boolean {
  return SENSITIVE_HEADER.test(header);
}

export type MappedRow = {
  key: string;
  values: Record<string, unknown>;
  /** Cells that were read in a forgiving way, such as `TBD` taken as empty. */
  warnings: string[];
};

/** Every problem found in one row, so a person fixes the row once. Partial values let later checks go on. */
export class RowIssues extends CellError {
  readonly messages: string[];
  readonly values: Record<string, unknown>;
  constructor(messages: string[], values: Record<string, unknown>) {
    super(messages.join('; '));
    this.messages = messages;
    this.values = values;
  }
}

/** One cell: empty markers read as empty, anything else through the column's parser. */
function readCell(column: Column, cell: string, problems: string[], warnings: string[]): unknown {
  if (cell !== '' && isEmptyMarker(cell)) {
    warnings.push(`${column.header}: "${cell}" was read as empty`);
    return null;
  }
  if (cell === '') {
    return null;
  }
  try {
    return column.parse(cell, (message) => warnings.push(`${column.header}: ${message}`));
  } catch (error) {
    if (!(error instanceof CellError)) {
      throw error;
    }
    problems.push(`${column.header}: ${error.message}`);
    return null;
  }
}

/** Reads one CSV row through its kind's mapping. Throws RowIssues listing every cell that cannot be read. */
export function mapRow(mapping: Mapping, cells: Record<string, string>): MappedRow {
  const key = (cells[mapping.keyHeader] ?? '').trim();
  const problems = key ? [] : [`Missing ${mapping.keyHeader}`];
  const warnings: string[] = [];
  const values: Record<string, unknown> = {};
  for (const column of mapping.columns) {
    const value = readCell(column, (cells[column.header] ?? '').trim(), problems, warnings);
    if (value === null && column.required) {
      problems.push(`Missing ${column.header}`);
    }
    values[column.field] = value;
  }
  if (problems.length > 0) {
    throw new RowIssues([...new Set(problems)], values);
  }
  return { key, values, warnings };
}
