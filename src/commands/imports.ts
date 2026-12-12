import type { DatabaseSync } from 'node:sqlite';
import { SIGHT_CHECKED } from '../auth/scope.ts';
import { z } from 'zod';
import { AppError } from '../errors.ts';
import { KINDS } from '../import/mappings.ts';
import type { Kind } from '../import/mappings.ts';
import { defineCommand, runNested } from './gateway.ts';
import type { AuditEntry, CommandRegistry, HandlerContext, HandlerOutcome } from './gateway.ts';
import { importHistoryCommands } from './import-history.ts';
import { importMappingCommands } from './import-mappings.ts';
import { importUndoCommands } from './import-undo.ts';
import { importUpdateCommands } from './import-update.ts';
import { ADMIN_ONLY, idField } from './shared.ts';

type Data = Record<string, unknown>;

/** The table each kind's records live in. */
const TABLES: Record<Kind, string> = {
  companies: 'companies',
  contacts: 'contacts',
  memberships: 'memberships',
  deals: 'deals',
  loans: 'loans',
  activities: 'activities',
  tasks: 'tasks',
};

type Run = (command: string, input: Data, version?: number) => { id: string; version: number };

function companySteps(data: Data, run: Run): string {
  const { ownerId, ...fields } = data;
  const created = run('company.create', { ...fields, confirmDuplicate: true });
  if (ownerId) {
    run('company.setOwner', { id: created.id, ownerId }, created.version);
  }
  return created.id;
}

/** A contact takes the first associated company on creation and the others as further links. */
function contactSteps(data: Data, run: Run): string {
  const { ownerId, extraCompanyIds, ...fields } = data;
  const created = run('contact.create', { ...fields, confirmDuplicate: true });
  if (ownerId) {
    run('contact.setOwner', { id: created.id, ownerId }, created.version);
  }
  for (const companyId of (extraCompanyIds as string[] | undefined) ?? []) {
    run('companyContact.add', { companyId, contactId: created.id, role: 'other' });
  }
  return created.id;
}

function membershipSteps(data: Data, run: Run): string {
  const { closedOn, ...fields } = data;
  const opened = run('membership.open', fields);
  if (closedOn) {
    run('membership.close', { id: opened.id, closedOn }, opened.version);
  }
  return opened.id;
}

const DEAL_TERM_KEYS = [
  'rateBasisPoints',
  'termMonths',
  'amortizationMonths',
  'purpose',
  'collateral',
  'propertyAddress',
  'nextStep',
  'nextStepOn',
];

function dealSteps(data: Data, run: Run): string {
  const created = run('deal.create', {
    companyId: data.companyId,
    pipelineId: data.pipelineId,
    name: data.name,
    product: data.product ?? 'other',
    requestedAmountCents: data.amountCents,
    expectedCloseOn: data.closeDate,
    ownerId: data.ownerId ?? null,
    primaryContactId: data.primaryContactId,
    referralSourceId: data.referralSourceId ?? null,
    ...Object.fromEntries(DEAL_TERM_KEYS.map((key) => [key, data[key] ?? null])),
  });
  // Every associated contact goes on the deal; the first is also its primary contact.
  const roles = (data.contactRoles ?? {}) as Record<string, string>;
  for (const contactId of (data.contactIds as string[] | undefined) ?? []) {
    run('dealContact.add', { dealId: created.id, contactId, role: roles[contactId] ?? 'other' });
  }
  if (data.stageKind === 'won') {
    run('deal.win', { id: created.id, closedOn: data.closeDate }, created.version);
  } else if (data.stageKind === 'lost') {
    const lost = { id: created.id, lostReason: data.lostReason, lostDetail: data.lostDetail };
    run('deal.lose', { ...lost, closedOn: data.closeDate }, created.version);
  } else {
    moveToStage(created, data, run);
  }
  return created.id;
}

function moveToStage(created: { id: string; version: number }, data: Data, run: Run): void {
  try {
    run('deal.move', { id: created.id, stageId: data.stageId }, created.version);
  } catch (error) {
    // The pipeline's first stage is where a new deal already sits.
    if (!(error instanceof AppError) || error.status !== 409) {
      throw error;
    }
  }
}

function loanSteps(data: Data, run: Run): string {
  const open = data.status === 'pending' ? 'pending' : 'booked';
  const created = run('loan.create', {
    loanNumber: data.loanNumber,
    borrowerCompanyId: data.borrowerCompanyId,
    product: data.product ?? 'other',
    originalAmountCents: data.originalAmountCents,
    rateBasisPoints: data.rateBasisPoints,
    maturityOn: data.maturityOn,
    status: open,
    officerId: data.officerId,
  });
  let version = created.version;
  if (data.balanceCents !== null && data.balanceCents !== undefined) {
    const balance = run(
      'loan.updateBalance',
      { id: created.id, currentBalanceCents: data.balanceCents, balanceAsOf: data.balanceAsOf },
      version,
    );
    version = balance.version;
  }
  if (data.closedOn) {
    run('loan.close', { id: created.id, status: data.status, closedOn: data.closedOn }, version);
  }
  return created.id;
}

/** A task keeps its owner and due date; a completed one is closed in the same import. */
function taskSteps(data: Data, run: Run): string {
  const { status, ...fields } = data;
  const created = run('task.create', fields);
  if (status === 'done') {
    run('task.complete', { id: created.id }, created.version);
  }
  return created.id;
}

/** An activity is written by `import.activity`, which keeps its date, author and team. */
function activitySteps(data: Data, run: Run): string {
  return run('import.activity', data).id;
}

const STEPS: Record<Kind, (data: Data, run: Run) => string> = {
  companies: companySteps,
  contacts: contactSteps,
  memberships: membershipSteps,
  deals: dealSteps,
  loans: loanSteps,
  activities: activitySteps,
  tasks: taskSteps,
};

/** Claims the source record for the new row; an import row starts as `manual` and is marked here. */
function linkSource(db: DatabaseSync, kind: Kind, sourceRecordId: string, id: string): void {
  const table = TABLES[kind];
  const extra = kind === 'deals' ? ", origin = 'import'" : '';
  db.prepare(`UPDATE ${table} ${SIGHT_CHECKED} SET source_record_id = ?${extra} WHERE id = ?`).run(
    sourceRecordId,
    id,
  );
  db.prepare("UPDATE source_records SET record_id = ? WHERE id = ? AND record_id = ''").run(
    id,
    sourceRecordId,
  );
}

function auditOf(step: HandlerOutcome): AuditEntry {
  const { recordType, recordId, before, after } = step;
  return { recordType, recordId, before, after };
}

type Input = { kind: Kind; sourceRecordId: string; data: Data };

/**
 * The commands that make a record and put a new deal in its stage. They run at the source's `Create Date`,
 * so created counts, conversion days and days in stage see the real age; everything else runs at import time.
 */
const CREATING = new Set(['company.create', 'contact.create', 'deal.create', 'deal.move']);

function importRow({ db, actor, input, now, registry }: HandlerContext<Input>): HandlerOutcome {
  if (!registry) {
    throw new AppError(500, 'The import needs the command registry');
  }
  const { createdAt, ...data } = input.data;
  const sourceTime = typeof createdAt === 'string' ? createdAt : now;
  const audits: HandlerOutcome[] = [];
  const run: Run = (command, step, version) => {
    const at = CREATING.has(command) ? sourceTime : now;
    const done = runNested(db, actor, command, registry, step, version, at);
    audits.push(done);
    return done.result as { id: string; version: number };
  };
  const id = STEPS[input.kind](data, run);
  linkSource(db, input.kind, input.sourceRecordId, id);
  const [main, ...rest] = audits;
  if (!main) {
    throw new AppError(500, 'The import wrote nothing');
  }
  const related: AuditEntry[] = [
    ...rest.map(auditOf),
    ...audits.flatMap((entry) => entry.related ?? []),
  ];
  return { ...main, result: { id, kind: input.kind }, related };
}

const importRowCommand = defineCommand({
  schema: z.strictObject({
    kind: z.enum(KINDS),
    sourceRecordId: idField,
    data: z.record(z.string(), z.unknown()),
  }),
  roles: ADMIN_ONLY,
  handler: importRow,
});

/** B11: `import.row` creates one imported record through the ordinary commands and links its source record. */
export const importCommands: CommandRegistry = {
  'import.row': importRowCommand,
  ...importUpdateCommands,
  ...importUndoCommands,
  ...importMappingCommands,
  ...importHistoryCommands,
};
