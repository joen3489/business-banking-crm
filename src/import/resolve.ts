import type { DatabaseSync } from 'node:sqlite';
import { normalizeName } from '../domain/normalize.ts';
import { CellError, MAPPINGS } from './mappings.ts';
import type { Kind } from './mappings.ts';
import { dealData } from './resolve-deals.ts';
import { activityData, taskData } from './resolve-history.ts';
import { ids, linkedRecord, productOf, userId } from './resolve-shared.ts';
import type { ResolveContext, Resolved, Values } from './resolve-shared.ts';

export { importedRecord } from './resolve-shared.ts';
export type { Duplicate, ResolveContext, Resolved } from './resolve-shared.ts';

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

function companyData(context: ResolveContext, values: Values): Resolved {
  const { db } = context;
  const warnings: string[] = [];
  const { ownerEmail, ...fields } = values;
  const name = String(values.legalName);
  const existing = ids(
    db
      .prepare(
        // A merged-away company stands for its survivor: the duplicate list points at the live record.
        'SELECT DISTINCT COALESCE(merged_into_id, id) AS id FROM companies WHERE name_normalized = ?',
      )
      .all(normalizeName(name)),
  );
  return {
    data: { ...fields, ownerId: userId(context, ownerEmail, warnings) },
    warnings,
    duplicate: existing.length ? { field: 'name', value: name, existingIds: existing } : null,
  };
}

/** The associated companies of a contact, in the file's order (`9008;9001`); the first one imported is the contact's company. */
function contactCompanies(db: DatabaseSync, cell: unknown, warnings: string[]) {
  const keys = typeof cell === 'string' ? cell.split(';').map((key) => key.trim()) : [];
  const linked = keys
    .filter(Boolean)
    .map((key) => linkedRecord(db, key, 'company', warnings))
    .filter((id): id is string => Boolean(id));
  return { companyId: linked[0] ?? null, extraCompanyIds: [...new Set(linked.slice(1))] };
}

function contactData(context: ResolveContext, values: Values): Resolved {
  const { db } = context;
  const warnings: string[] = [];
  const { companySourceKey, ownerEmail, ...fields } = values;
  const address = typeof values.email === 'string' ? values.email : null;
  const existing = address
    ? ids(
        db
          .prepare(
            `SELECT DISTINCT COALESCE(c.merged_into_id, c.id) AS id FROM contact_methods m
             JOIN contacts c ON c.id = m.contact_id
             WHERE m.kind = 'email' AND m.value_normalized = ?`,
          )
          .all(address),
      )
    : [];
  const companies = contactCompanies(db, companySourceKey, warnings);
  return {
    data: { ...fields, ...companies, ownerId: userId(context, ownerEmail, warnings) },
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
    case 'activities':
      return activityData(context, values);
    case 'tasks':
      return taskData(context, values);
  }
}

export function recordTypeOf(kind: Kind): string {
  return MAPPINGS[kind].recordType;
}
