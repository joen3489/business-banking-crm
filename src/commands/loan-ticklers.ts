import { z } from 'zod';
import { SIGHT_CHECKED } from '../auth/scope.ts';
import { addMonths } from '../dates.ts';
import { TICKLER_KINDS, vocabField } from '../domain/vocab.ts';
import { AppError } from '../errors.ts';
import { defineCommand } from './gateway.ts';
import type { CommandRegistry } from './gateway.ts';
import {
  MANAGERS,
  WRITERS,
  idField,
  insertRow,
  isoDate,
  optionalText,
  outcome,
  reload,
  requireRow,
  updateRow,
  versionOf,
} from './shared.ts';
import type { Row } from './shared.ts';

export const TICKLER_FREQUENCIES = ['once', 'monthly', 'quarterly', 'annual'] as const;
type Frequency = (typeof TICKLER_FREQUENCIES)[number];

const MONTHS: Record<Frequency, number> = { once: 0, monthly: 1, quarterly: 3, annual: 12 };

type TicklerRow = Row & {
  loan_id: string;
  frequency: Frequency;
  next_due_on: string | null;
};

/** The next due date after one is received: a recurring tickler rolls on from its due date. */
export function nextDueAfter(frequency: Frequency, dueOn: string): string | null {
  return frequency === 'once' ? null : addMonths(dueOn, MONTHS[frequency]);
}

const fields = {
  kind: vocabField(TICKLER_KINDS),
  frequency: z.enum(TICKLER_FREQUENCIES),
  nextDueOn: isoDate,
  note: optionalText(500),
};

/** A tickler belongs to an open loan the actor can see (404 for another team's). */
function requireOpenLoan(db: Parameters<typeof requireRow>[0], loanId: string): void {
  const loan = requireRow<Row & { closed_on: string | null }>(db, 'loans', loanId, 'Loan');
  if (loan.closed_on !== null) {
    throw new AppError(409, 'This loan is closed and can no longer be changed.');
  }
}

export const ticklerAdd = defineCommand({
  schema: z.strictObject({ loanId: idField, ...fields }),
  roles: WRITERS,
  handler: ({ db, actor, input, now }) => {
    requireOpenLoan(db, input.loanId);
    const id = insertRow(db, 'loan_ticklers', now, {
      loan_id: input.loanId,
      kind: input.kind,
      frequency: input.frequency,
      next_due_on: input.nextDueOn,
      note: input.note,
      created_by: actor.id,
    });
    return reload(db, 'loan_ticklers', 'loan_tickler', id, null);
  },
});

export const ticklerUpdate = defineCommand({
  schema: z.strictObject({ id: idField, ...fields }),
  roles: WRITERS,
  currentVersion: versionOf('loan_ticklers'),
  handler: ({ db, input, now }) => {
    const before = requireRow<TicklerRow>(db, 'loan_ticklers', input.id, 'Tickler');
    requireOpenLoan(db, before.loan_id);
    updateRow(db, 'loan_ticklers', input.id, now, {
      kind: input.kind,
      frequency: input.frequency,
      next_due_on: input.nextDueOn,
      note: input.note,
    });
    return reload(db, 'loan_ticklers', 'loan_tickler', input.id, before);
  },
});

/** Marks the document received; a recurring tickler moves to its next due date. */
export const ticklerReceive = defineCommand({
  schema: z.strictObject({ id: idField, receivedOn: isoDate }),
  roles: WRITERS,
  currentVersion: versionOf('loan_ticklers'),
  handler: ({ db, input, now }) => {
    const before = requireRow<TicklerRow>(db, 'loan_ticklers', input.id, 'Tickler');
    requireOpenLoan(db, before.loan_id);
    if (before.next_due_on === null) {
      throw new AppError(409, 'This tickler was already received.');
    }
    updateRow(db, 'loan_ticklers', input.id, now, {
      last_received_on: input.receivedOn,
      next_due_on: nextDueAfter(before.frequency, before.next_due_on),
    });
    return reload(db, 'loan_ticklers', 'loan_tickler', input.id, before);
  },
});

export const ticklerRemove = defineCommand({
  schema: z.strictObject({ id: idField }),
  roles: WRITERS,
  currentVersion: versionOf('loan_ticklers'),
  handler: ({ db, input }) => {
    const before = requireRow<TicklerRow>(db, 'loan_ticklers', input.id, 'Tickler');
    db.prepare(`DELETE ${SIGHT_CHECKED} FROM loan_ticklers WHERE id = ?`).run(input.id);
    return outcome('loan_tickler', input.id, before, null);
  },
});

/** How far ahead Today warns about maturities with no renewal started; managers and admins set it. */
export const loanSettingsUpdate = defineCommand({
  schema: z.strictObject({
    id: z.literal('main'),
    renewalLookaheadDays: z.number().int().min(30).max(365),
  }),
  roles: MANAGERS,
  currentVersion: versionOf('loan_settings'),
  handler: ({ db, input, now }) => {
    const before = requireRow<Row>(db, 'loan_settings', 'main', 'Loan settings');
    updateRow(db, 'loan_settings', 'main', now, {
      renewal_lookahead_days: input.renewalLookaheadDays,
    });
    return reload(db, 'loan_settings', 'loan_settings', 'main', before);
  },
});

export const loanTicklerCommands: CommandRegistry = {
  'loanTickler.add': ticklerAdd,
  'loanTickler.update': ticklerUpdate,
  'loanTickler.receive': ticklerReceive,
  'loanTickler.remove': ticklerRemove,
  'loanSettings.update': loanSettingsUpdate,
};
