import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { AppError } from '../errors.ts';
import { assertExists } from './directory-shared.ts';
import { defineCommand } from './gateway.ts';
import type { AuditEntry, CommandRegistry, HandlerOutcome } from './gateway.ts';
import {
  findRow,
  idField,
  insertRow,
  isoDate,
  MANAGERS,
  optionalId,
  outcome,
  requireRow,
  updateRow,
  versionOf,
  WRITERS,
} from './shared.ts';
import type { Row } from './shared.ts';

export type MembershipRow = Row & {
  member_number: string;
  company_id: string | null;
  contact_id: string | null;
  opened_on: string;
  closed_on: string | null;
  branch_id: string | null;
};

export type Holder = {
  table: 'companies' | 'contacts';
  type: 'company' | 'contact';
  id: string;
};
type Lifecycle = 'prospect' | 'member' | 'former_member';

const memberNumber = z.string().trim().min(1).max(40);

function holderOf(membership: MembershipRow): Holder {
  return membership.company_id
    ? { table: 'companies', type: 'company', id: membership.company_id }
    : { table: 'contacts', type: 'contact', id: membership.contact_id ?? '' };
}

/** The lifecycle a record's memberships imply: open means member, only closed means former. */
export function lifecycleFromMemberships(db: DatabaseSync, holder: Holder): Lifecycle {
  const column = holder.type === 'company' ? 'company_id' : 'contact_id';
  const rows = db
    .prepare(`SELECT closed_on FROM memberships WHERE ${column} = ? AND archived_at IS NULL`)
    .all(holder.id) as { closed_on: string | null }[];
  if (rows.some((row) => row.closed_on === null)) {
    return 'member';
  }
  return rows.length ? 'former_member' : 'prospect';
}

/**
 * Sets the holder's lifecycle from its memberships. Returns the audit entry for the company or
 * contact when it changed, or null when it already agreed. Only membership commands call this.
 */
export function recomputeLifecycle(
  db: DatabaseSync,
  holder: Holder,
  now: string,
): AuditEntry | null {
  const before = requireRow<Row & { lifecycle: string }>(db, holder.table, holder.id, holder.type);
  const lifecycle = lifecycleFromMemberships(db, holder);
  if (before.lifecycle === lifecycle) {
    return null;
  }
  updateRow(db, holder.table, holder.id, now, { lifecycle });
  const after = requireRow<Row>(db, holder.table, holder.id, holder.type);
  return { recordType: holder.type, recordId: holder.id, before, after };
}

function withLifecycle(
  db: DatabaseSync,
  membershipId: string,
  before: MembershipRow | null,
  now: string,
): HandlerOutcome {
  const after = requireRow<MembershipRow>(db, 'memberships', membershipId, 'Membership');
  const change = recomputeLifecycle(db, holderOf(after), now);
  const base = outcome('membership', after.id, before, after);
  return change ? { ...base, related: [change] } : base;
}

function refuseOpenOne(db: DatabaseSync, holder: Holder, exceptId: string): void {
  const column = holder.type === 'company' ? 'company_id' : 'contact_id';
  const found = db
    .prepare(
      `SELECT 1 FROM memberships WHERE ${column} = ? AND closed_on IS NULL AND id <> ? AND archived_at IS NULL`,
    )
    .get(holder.id, exceptId);
  if (found) {
    throw new AppError(409, `This ${holder.type} already has an open membership.`);
  }
}

function refuseTakenNumber(db: DatabaseSync, number: string, exceptId: string): void {
  const found = db
    .prepare('SELECT 1 FROM memberships WHERE member_number = ? AND id <> ?')
    .get(number, exceptId);
  if (found) {
    throw new AppError(409, `Member number ${number} is already in use.`);
  }
}

function refuseClosedBeforeOpened(openedOn: string, closedOn: string | null): void {
  if (closedOn !== null && closedOn < openedOn) {
    throw new AppError(400, 'The closing date cannot be before the opening date.');
  }
}

function ownerBranch(db: DatabaseSync, holder: Holder): string | null {
  const row = findRow<{ branch_id?: string | null }>(db, holder.table, holder.id);
  return row?.branch_id ?? null;
}

const openSchema = z
  .strictObject({
    companyId: optionalId,
    contactId: optionalId,
    memberNumber,
    openedOn: isoDate,
    branchId: optionalId,
  })
  .refine((input) => Boolean(input.companyId) !== Boolean(input.contactId), {
    message: 'Choose either a company or a person',
    path: ['companyId'],
  });

const membershipOpen = defineCommand({
  schema: openSchema,
  roles: WRITERS,
  handler: ({ db, actor, input, now }) => {
    const holder: Holder = input.companyId
      ? { table: 'companies', type: 'company', id: input.companyId }
      : { table: 'contacts', type: 'contact', id: input.contactId ?? '' };
    const record = requireRow<Row & { archived_at: string | null }>(
      db,
      holder.table,
      holder.id,
      holder.type === 'company' ? 'Company' : 'Person',
    );
    if (record.archived_at) {
      throw new AppError(400, 'Restore the record before opening a membership.');
    }
    assertExists(db, 'branches', input.branchId, 'branch');
    refuseOpenOne(db, holder, '');
    refuseTakenNumber(db, input.memberNumber, '');
    const id = insertRow(db, 'memberships', now, {
      member_number: input.memberNumber,
      company_id: input.companyId,
      contact_id: input.contactId,
      opened_on: input.openedOn,
      branch_id: input.branchId ?? ownerBranch(db, holder),
      created_by: actor.id,
    });
    return withLifecycle(db, id, null, now);
  },
});

const membershipClose = defineCommand({
  schema: z.strictObject({ id: idField, closedOn: isoDate }),
  roles: WRITERS,
  currentVersion: versionOf('memberships'),
  handler: ({ db, input, now }) => {
    const before = requireRow<MembershipRow>(db, 'memberships', input.id, 'Membership');
    if (before.closed_on !== null) {
      throw new AppError(409, 'This membership is already closed.');
    }
    refuseClosedBeforeOpened(before.opened_on, input.closedOn);
    updateRow(db, 'memberships', input.id, now, { closed_on: input.closedOn });
    return withLifecycle(db, input.id, before, now);
  },
});

const membershipReopen = defineCommand({
  schema: z.strictObject({ id: idField }),
  roles: MANAGERS,
  currentVersion: versionOf('memberships'),
  handler: ({ db, input, now }) => {
    const before = requireRow<MembershipRow>(db, 'memberships', input.id, 'Membership');
    if (before.closed_on === null) {
      throw new AppError(409, 'This membership is already open.');
    }
    refuseOpenOne(db, holderOf(before), before.id);
    updateRow(db, 'memberships', input.id, now, { closed_on: null });
    return withLifecycle(db, input.id, before, now);
  },
});

const membershipCorrect = defineCommand({
  schema: z.strictObject({
    id: idField,
    memberNumber,
    openedOn: isoDate,
    branchId: optionalId,
  }),
  roles: MANAGERS,
  currentVersion: versionOf('memberships'),
  handler: ({ db, input, now }) => {
    const before = requireRow<MembershipRow>(db, 'memberships', input.id, 'Membership');
    assertExists(db, 'branches', input.branchId, 'branch');
    refuseTakenNumber(db, input.memberNumber, input.id);
    refuseClosedBeforeOpened(input.openedOn, before.closed_on);
    updateRow(db, 'memberships', input.id, now, {
      member_number: input.memberNumber,
      opened_on: input.openedOn,
      branch_id: input.branchId,
    });
    return withLifecycle(db, input.id, before, now);
  },
});

export const membershipCommands: CommandRegistry = {
  'membership.open': membershipOpen,
  'membership.close': membershipClose,
  'membership.reopen': membershipReopen,
  'membership.correct': membershipCorrect,
};
