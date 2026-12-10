import type { DatabaseSync } from 'node:sqlite';
import { normalizeName } from '../domain/normalize.ts';
import { CellError, MAPPINGS } from './mappings.ts';
import type { Kind } from './mappings.ts';
import { ownerTarget, roleTarget, vocabularyTarget } from './mapping-lookup.ts';

export type Duplicate = { field: 'name' | 'email'; value: string; existingIds: string[] };

export type Resolved = {
  /** What the `import.row` command receives, with every link turned into a record id. */
  data: Record<string, unknown>;
  warnings: string[];
  duplicate: Duplicate | null;
};

export type ResolveContext = { db: DatabaseSync; adminUserId: string; today: string };

type Values = Record<string, unknown>;

function ids(rows: unknown[]): string[] {
  return (rows as { id: string }[]).map((row) => row.id);
}

/** The record an earlier import created from this source key, or null. */
export function importedRecord(db: DatabaseSync, key: string, recordType: string): string | null {
  const row = db
    .prepare(
      `SELECT record_id FROM source_records
       WHERE source_key = ? AND record_type = ? AND record_id <> '' LIMIT 1`,
    )
    .get(`${recordType}:${key}`, recordType) as { record_id: string } | undefined;
  return row?.record_id ?? null;
}

/** The user an owner value stands for. An unknown owner goes to the importing admin, with a warning. */
function userId(context: ResolveContext, value: unknown, warnings: string[]): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const found = ownerTarget(context.db, value);
  if (!found) {
    warnings.push(`No user matches the owner "${value}"; assigned to the importing admin`);
  }
  return found ?? context.adminUserId;
}

/** A product key for the cell, `other` when the column is empty. Unknown values are stopped earlier. */
function productOf(db: DatabaseSync, value: unknown): string {
  const found = typeof value === 'string' ? vocabularyTarget(db, 'product', value) : null;
  return found ?? 'other';
}

/** The only record with this normalized name in the table; two or none is an error, never a guess. */
function onlyNamed(db: DatabaseSync, table: string, name: string): string {
  const found = ids(
    db.prepare(`SELECT id FROM ${table} WHERE name_normalized = ?`).all(normalizeName(name)),
  );
  if (found.length !== 1) {
    throw new CellError(
      found.length ? `More than one record is named "${name}"` : `No record is named "${name}"`,
    );
  }
  return found[0] ?? '';
}

function linkedRecord(db: DatabaseSync, value: unknown, recordType: string, warnings: string[]) {
  if (typeof value !== 'string') {
    return null;
  }
  const found = importedRecord(db, value, recordType);
  if (!found) {
    warnings.push(`${recordType} ${value} has not been imported; link left empty`);
  }
  return found;
}

function companyData(context: ResolveContext, values: Values): Resolved {
  const { db } = context;
  const warnings: string[] = [];
  const { ownerEmail, ...fields } = values;
  const name = String(values.legalName);
  const existing = ids(
    db.prepare('SELECT id FROM companies WHERE name_normalized = ?').all(normalizeName(name)),
  );
  return {
    data: { ...fields, ownerId: userId(context, ownerEmail, warnings) },
    warnings,
    duplicate: existing.length ? { field: 'name', value: name, existingIds: existing } : null,
  };
}

function contactData(context: ResolveContext, values: Values): Resolved {
  const { db } = context;
  const warnings: string[] = [];
  const { companySourceKey, ...fields } = values;
  const address = typeof values.email === 'string' ? values.email : null;
  const existing = address
    ? ids(
        db
          .prepare(
            `SELECT DISTINCT contact_id AS id FROM contact_methods
             WHERE kind = 'email' AND value_normalized = ?`,
          )
          .all(address),
      )
    : [];
  const companyId = linkedRecord(db, companySourceKey, 'company', warnings);
  return {
    data: { ...fields, companyId },
    warnings,
    duplicate: existing.length
      ? { field: 'email', value: address ?? '', existingIds: existing }
      : null,
  };
}

function branchNamed(db: DatabaseSync, name: unknown, warnings: string[]): string | null {
  if (typeof name !== 'string') {
    return null;
  }
  const row = db
    .prepare('SELECT id FROM branches WHERE name = ? COLLATE NOCASE AND archived = 0')
    .get(name) as { id: string } | undefined;
  if (!row) {
    warnings.push(`No branch is named "${name}"; left empty`);
  }
  return row?.id ?? null;
}

const COMPANY_HOLDERS = ['company', 'business', 'organization'];
const PERSON_HOLDERS = ['person', 'individual', 'member'];

function membershipData(context: ResolveContext, values: Values, key: string): Resolved {
  const { db } = context;
  const warnings: string[] = [];
  const holderType = String(values.holderType).toLowerCase();
  const holderName = String(values.holderName);
  const isCompany = COMPANY_HOLDERS.includes(holderType);
  if (!isCompany && !PERSON_HOLDERS.includes(holderType)) {
    throw new CellError(`Unknown holder type "${values.holderType}"`);
  }
  const holderId = onlyNamed(db, isCompany ? 'companies' : 'contacts', holderName);
  const branchId = branchNamed(db, values.branchName, warnings);
  return {
    data: {
      memberNumber: key,
      companyId: isCompany ? holderId : null,
      contactId: isCompany ? null : holderId,
      openedOn: values.openedOn,
      closedOn: values.closedOn,
      branchId,
    },
    warnings,
    duplicate: null,
  };
}

/** Pipelines and stages are matched by name exactly (ignoring case); unknown names are errors. */
function stageOf(db: DatabaseSync, pipelineName: string, stageName: string) {
  const pipeline = db
    .prepare('SELECT id FROM pipelines WHERE name = ? COLLATE NOCASE AND archived = 0')
    .get(pipelineName) as { id: string } | undefined;
  if (!pipeline) {
    throw new CellError(`Unknown pipeline "${pipelineName}"`);
  }
  const stage = db
    .prepare(
      `SELECT id, kind FROM pipeline_stages
       WHERE pipeline_id = ? AND name = ? COLLATE NOCASE AND archived = 0`,
    )
    .get(pipeline.id, stageName) as { id: string; kind: string } | undefined;
  if (!stage) {
    throw new CellError(`Unknown stage "${stageName}" in pipeline "${pipelineName}"`);
  }
  return { pipelineId: pipeline.id, stageId: stage.id, stageKind: stage.kind };
}

const TERM_KEYS = [
  'rateBasisPoints',
  'termMonths',
  'amortizationMonths',
  'purpose',
  'collateral',
  'propertyAddress',
  'nextStep',
  'nextStepOn',
];

/** The loan terms of a deal row; blank cells stay null. */
function dealTerms(values: Values): Values {
  return Object.fromEntries(TERM_KEYS.map((key) => [key, values[key] ?? null]));
}

function dealData(context: ResolveContext, values: Values): Resolved {
  const { db } = context;
  const warnings: string[] = [];
  const stage = stageOf(db, String(values.pipelineName), String(values.stageName));
  const companyKey = String(values.companySourceKey);
  const companyId = importedRecord(db, companyKey, 'company');
  if (!companyId) {
    throw new CellError(`Company ${companyKey} has not been imported`);
  }
  const contactKeys = (values.contactSourceKeys as string[] | null) ?? [];
  const contactIds = [
    ...new Set(contactKeys.map((key) => linkedRecord(db, key, 'contact', warnings))),
  ].filter((id): id is string => Boolean(id));
  return {
    data: {
      ...stage,
      companyId,
      primaryContactId: contactIds[0] ?? null,
      contactIds,
      contactRoles: contactRoles(db, values, contactKeys, warnings),
      referralSourceId: referralSourceNamed(db, values.referralSourceText, warnings),
      name: values.name,
      amountCents: values.amountCents,
      closeDate: values.closeDate,
      ownerId: userId(context, values.ownerEmail, warnings),
      product: productOf(db, values.productText),
      ...dealTerms(values),
      ...lostOutcome(db, stage.stageKind, values),
    },
    warnings,
    duplicate: null,
  };
}

/** The deal role of each associated contact, by position in the label list; unmapped labels are Other. */
function contactRoles(db: DatabaseSync, values: Values, keys: string[], warnings: string[]) {
  const labels = (values.contactLabels as string[] | null) ?? [];
  const roles: Record<string, string> = {};
  keys.forEach((key, index) => {
    const label = labels[index];
    const found = label ? roleTarget(db, label) : 'other';
    if (label && !found) {
      warnings.push(`Association label "${label}" has no mapping; contact ${key} gets role Other`);
    }
    const contactId = importedRecord(db, key, 'contact');
    if (contactId) {
      roles[contactId] = found ?? 'other';
    }
  });
  return roles;
}

/** The one active referral source with this name, or null with a warning. */
function referralSourceNamed(db: DatabaseSync, name: unknown, warnings: string[]): string | null {
  if (typeof name !== 'string') {
    return null;
  }
  const found = ids(
    db
      .prepare('SELECT id FROM referral_sources WHERE name = ? COLLATE NOCASE AND active = 1')
      .all(name),
  );
  if (found.length !== 1) {
    warnings.push(
      found.length
        ? `More than one referral source is named "${name}"; left empty`
        : `No referral source is named "${name}"; left empty`,
    );
  }
  return found.length === 1 ? (found[0] ?? null) : null;
}

/** A lost deal records the member's outcome, from the mapped HubSpot reason; never a credit decision. */
function lostOutcome(db: DatabaseSync, stageKind: string, values: Values): Values {
  if (stageKind !== 'lost') {
    return {};
  }
  const reason = typeof values.lostReasonText === 'string' ? values.lostReasonText : null;
  if (!reason) {
    throw new CellError('A lost deal needs a Closed lost reason');
  }
  const lostReason = vocabularyTarget(db, 'lost_reason', reason);
  if (!lostReason) {
    throw new CellError(`Lost reason "${reason}" has no mapping`);
  }
  return { lostReason, lostDetail: null };
}

const OPEN_LOAN = ['pending', 'booked'];
const CLOSED_LOAN = ['paid_off', 'charged_off'];

/** The borrower company, or null with a warning: a loan may wait for its borrower, never a guess. */
function loanBorrower(db: DatabaseSync, values: Values, warnings: string[]): string | null {
  if (typeof values.borrowerMemberNumber === 'string') {
    const row = db
      .prepare('SELECT company_id FROM memberships WHERE member_number = ?')
      .get(values.borrowerMemberNumber) as { company_id: string | null } | undefined;
    if (row?.company_id) {
      return row.company_id;
    }
    if (typeof values.borrowerName !== 'string') {
      warnings.push(
        `Member number ${values.borrowerMemberNumber} is not a company member; borrower left unlinked`,
      );
      return null;
    }
  }
  if (typeof values.borrowerName !== 'string') {
    throw new CellError('Missing borrower_member_number or borrower_name');
  }
  const found = ids(
    db
      .prepare('SELECT id FROM companies WHERE name_normalized = ?')
      .all(normalizeName(values.borrowerName)),
  );
  if (found.length === 1) {
    return found[0] ?? null;
  }
  const problem = found.length ? 'more than one company has that name' : 'no company has that name';
  warnings.push(
    `Borrower "${values.borrowerName}": ${problem}; loan imported with the borrower not linked`,
  );
  return null;
}

function loanData(context: ResolveContext, values: Values, key: string): Resolved {
  const { db, adminUserId, today } = context;
  const warnings: string[] = [];
  const status = String(values.status).toLowerCase().replace(/\s+/g, '_');
  const known = status === 'active' || OPEN_LOAN.includes(status) || CLOSED_LOAN.includes(status);
  if (!known) {
    throw new CellError(`Unknown loan status "${values.status}"`);
  }
  if (CLOSED_LOAN.includes(status) && !values.closedOn) {
    throw new CellError('A closed loan needs closed_on');
  }
  const officerId = userId(context, values.officerEmail, warnings) ?? adminUserId;
  return {
    data: {
      loanNumber: key,
      borrowerCompanyId: loanBorrower(db, values, warnings),
      originalAmountCents: values.originalAmountCents,
      balanceCents: values.balanceCents,
      balanceAsOf: today,
      rateBasisPoints: values.rateBasisPoints,
      maturityOn: values.maturityOn,
      product: productOf(db, values.productText),
      status: status === 'active' ? 'booked' : status,
      closedOn: values.closedOn,
      officerId,
    },
    warnings,
    duplicate: null,
  };
}

/** Turns a mapped row into command input, resolving names and source keys to record ids. */
export function resolveRow(
  context: ResolveContext,
  kind: Kind,
  key: string,
  values: Values,
): Resolved {
  switch (kind) {
    case 'companies':
      return companyData(context, values);
    case 'contacts':
      return contactData(context, values);
    case 'memberships':
      return membershipData(context, values, key);
    case 'deals':
      return dealData(context, values);
    case 'loans':
      return loanData(context, values, key);
  }
}

export function recordTypeOf(kind: Kind): string {
  return MAPPINGS[kind].recordType;
}
