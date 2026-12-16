import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { SIGHT_CHECKED } from '../auth/scope.ts';
import { AppError } from '../errors.ts';
import { KINDS } from '../import/mappings.ts';
import type { Kind } from '../import/mappings.ts';
import { applyExtras, extrasSchema } from './import-extras.ts';
import type { Extras } from './import-extras.ts';
import { defineCommand, runNested } from './gateway.ts';
import type { AuditEntry, CommandRegistry, HandlerContext, HandlerOutcome } from './gateway.ts';
import { ADMIN_ONLY, idField, reload, requireRow, updateRow } from './shared.ts';
import type { Row } from './shared.ts';

type Data = Record<string, unknown>;
type Run = (command: string, input: Data, version?: number) => { id: string; version: number };

const TABLES: Partial<Record<Kind, string>> = {
  companies: 'companies',
  contacts: 'contacts',
  deals: 'deals',
  loans: 'loans',
};

/** Input name to column, for the commands that replace a whole record. */
const COLUMNS: Record<string, Record<string, string>> = {
  companies: {
    legalName: 'legal_name',
    dbaName: 'dba_name',
    entityType: 'entity_type',
    naicsCode: 'naics_code',
    industry: 'industry',
    annualRevenueCents: 'annual_revenue_cents',
    employeeCount: 'employee_count',
    website: 'website',
    phone: 'phone',
    street: 'street',
    city: 'city',
    state: 'state',
    postalCode: 'postal_code',
    branchId: 'branch_id',
    notes: 'notes',
  },
  contacts: { firstName: 'first_name', lastName: 'last_name', title: 'title', notes: 'notes' },
  deals: {
    name: 'name',
    product: 'product',
    expectedCloseOn: 'expected_close_on',
    primaryContactId: 'primary_contact_id',
    referralSourceId: 'referral_source_id',
    referredOn: 'referred_on',
    amountCents: 'amount_cents',
  },
  loans: {
    loanNumber: 'loan_number',
    rateBasisPoints: 'rate_bps',
    rateType: 'rate_type',
    rateIndex: 'rate_index',
    marginBasisPoints: 'margin_bps',
    originatedOn: 'originated_on',
    maturityOn: 'maturity_on',
    paymentFrequency: 'payment_frequency',
    collateral: 'collateral',
    collateralType: 'collateral_type',
    participation: 'participation',
    participationShareBasisPoints: 'participation_share_bps',
    sbaGuarantyBasisPoints: 'sba_guaranty_bps',
    officerId: 'officer_id',
    nextReviewOn: 'next_review_on',
    product: 'product',
    originalAmountCents: 'original_amount_cents',
    status: 'status',
  },
};

const UPDATE_COMMANDS: Record<string, string> = {
  companies: 'company.update',
  contacts: 'contact.update',
  deals: 'deal.update',
  loans: 'loan.update',
};

function currentInput(row: Row, kind: string): Data {
  const columns = COLUMNS[kind] ?? {};
  const record = row as unknown as Data;
  return Object.fromEntries(
    Object.entries(columns).map(([name, column]) => [name, record[column]]),
  );
}

/** Source field names that differ from the update command's input names. */
function inputNames(kind: string, changes: Data): Data {
  const { closeDate, ...rest } = changes;
  return kind === 'deals' && closeDate !== undefined
    ? { ...rest, expectedCloseOn: closeDate }
    : rest;
}

function applyChanges(input: Input, row: Row, run: Run): void {
  const { balanceCents, ...rest } = input.changes;
  let version = row.version;
  if (Object.keys(rest).length > 0) {
    const named = inputNames(input.kind, rest);
    const command = UPDATE_COMMANDS[input.kind] ?? '';
    version = run(
      command,
      { id: row.id, ...currentInput(row, input.kind), ...named },
      version,
    ).version;
  }
  if (input.kind === 'loans' && balanceCents !== undefined) {
    const asOf = (input.balanceAsOf as string | undefined) ?? new Date().toISOString().slice(0, 10);
    run(
      'loan.updateBalance',
      { id: row.id, currentBalanceCents: balanceCents, balanceAsOf: asOf },
      version,
    );
  }
}

type Input = {
  kind: Kind;
  recordId: string;
  sourceRecordId?: string | undefined;
  changes: Data;
  extras?: Extras | undefined;
  balanceAsOf?: string | undefined;
};

function auditOf(step: HandlerOutcome): AuditEntry {
  const { recordType, recordId, before, after } = step;
  return { recordType, recordId, before, after };
}

const RECORD_TYPES: Partial<Record<Kind, string>> = {
  companies: 'company',
  contacts: 'contact',
  deals: 'deal',
};

/** A changed `Create Date` moves the record's created time, as the first import set it. */
function setCreated(
  db: DatabaseSync,
  step: { table: string; kind: Kind; extras: Extras | undefined; now: string },
  id: string,
): HandlerOutcome | null {
  const type = RECORD_TYPES[step.kind];
  if (!step.extras?.createdAt || !type) {
    return null;
  }
  const before = requireRow<Row>(db, step.table, id, 'Record');
  updateRow(db, step.table, id, step.now, { created_at: step.extras.createdAt });
  return reload(db, step.table, type, id, before);
}

/** The new source version, when there is one, becomes the record's source and is linked to it. */
function linkVersion(db: DatabaseSync, table: string, input: Input): void {
  if (!input.sourceRecordId) {
    return;
  }
  db.prepare(`UPDATE ${table} ${SIGHT_CHECKED} SET source_record_id = ? WHERE id = ?`).run(
    input.sourceRecordId,
    input.recordId,
  );
  db.prepare("UPDATE source_records SET record_id = ? WHERE id = ? AND record_id = ''").run(
    input.recordId,
    input.sourceRecordId,
  );
}

function importUpdate({ db, actor, input, now, registry }: HandlerContext<Input>): HandlerOutcome {
  const table = TABLES[input.kind];
  if (!registry || !table) {
    throw new AppError(400, `Changed ${input.kind} rows are not applied to existing records`);
  }
  const row = requireRow<Row>(db, table, input.recordId, 'Record');
  const audits: HandlerOutcome[] = [];
  const run: Run = (command, data, version) => {
    const done = runNested(db, actor, command, registry, data, version, now);
    audits.push(done);
    return done.result as { id: string; version: number };
  };
  applyChanges(input, row, run);
  applyExtras(db, input.kind, input.recordId, input.extras ?? {}, run);
  const created = setCreated(
    db,
    { table, kind: input.kind, extras: input.extras, now },
    input.recordId,
  );
  if (created) {
    audits.push(created);
  }
  linkVersion(db, table, input);
  const [main, ...rest] = audits;
  if (!main) {
    throw new AppError(400, 'Nothing to change');
  }
  const related = [...rest.map(auditOf), ...audits.flatMap((entry) => entry.related ?? [])];
  return { ...main, result: { id: input.recordId }, related };
}

const importUpdateCommand = defineCommand({
  schema: z.strictObject({
    kind: z.enum(KINDS),
    recordId: idField,
    sourceRecordId: idField.optional(),
    changes: z.record(z.string(), z.unknown()),
    extras: extrasSchema.optional(),
    balanceAsOf: z.string().optional(),
  }),
  roles: ADMIN_ONLY,
  handler: importUpdate,
});

/** B40: `import.update` applies the changed fields of a re-imported source row through the ordinary commands. */
export const importUpdateCommands: CommandRegistry = { 'import.update': importUpdateCommand };
