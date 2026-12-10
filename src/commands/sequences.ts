import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { Actor } from '../auth/actor.ts';
import { SIGHT_CHECKED, requireVisible, visibleSql } from '../auth/scope.ts';
import { sightOf } from '../auth/sight.ts';
import type { Sight } from '../auth/sight.ts';
import { AppError } from '../errors.ts';
import type { StepRow } from '../sequences/rules.ts';
import type { TemplateRow } from './email-templates.ts';
import { defineCommand } from './gateway.ts';
import { holidayCommands } from './holidays.ts';
import {
  WRITERS,
  findRow,
  idField,
  insertRow,
  refuseIf,
  reload,
  requireRow,
  updateRow,
  versionOf,
} from './shared.ts';
import type { Row } from './shared.ts';

const TABLE = 'sequences';
const STEPS = 'sequence_steps';
const TIME = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be HH:MM');

export type SequenceRow = Row & {
  name: string;
  scope: 'shared' | 'personal';
  owner_user_id: string | null;
  archived_at: string | null;
  daily_limit: number;
  send_window_start: string;
  send_window_end: string;
  business_days_only: number;
};

const settings = {
  name: z.string().trim().min(1).max(120),
  dailyLimit: z.number().int().min(1).max(500).default(50),
  windowStart: TIME.default('08:00'),
  windowEnd: TIME.default('17:00'),
  businessDaysOnly: z.boolean().default(true),
};

export const isManager = (actor: Actor) => actor.role === 'admin' || actor.role === 'manager';

/**
 * A sequence outside the actor's sight, or another user's personal one, reads as missing. A shared
 * one needs a manager to change.
 */
export function ownSequence(db: DatabaseSync, actor: Actor, id: string): SequenceRow {
  const row = requireVisible<SequenceRow>(db, sightOf(db, actor), TABLE, id, 'Sequence');
  if (row.scope === 'personal' && row.owner_user_id !== actor.id) {
    throw new AppError(404, 'Sequence not found');
  }
  if (row.scope === 'shared' && !isManager(actor)) {
    throw new AppError(403, 'Only admins and managers change shared sequences');
  }
  return row;
}

/** Any signed-in writer may enroll in a shared sequence or their own; another banker's reads as missing. */
export function usableSequence(db: DatabaseSync, actor: Actor, id: string): SequenceRow {
  const row = requireVisible<SequenceRow>(db, sightOf(db, actor), TABLE, id, 'Sequence');
  if (row.scope === 'personal' && row.owner_user_id !== actor.id) {
    throw new AppError(404, 'Sequence not found');
  }
  return row;
}

/** Names are unique among the sequences the actor can see, so another team's names stay unseen. */
function requireFreeName(
  db: DatabaseSync,
  sight: Sight,
  owner: string | null,
  name: string,
  exceptId = '',
) {
  refuseIf(
    db,
    `SELECT 1 FROM sequences
     WHERE lower(name) = lower(?) AND coalesce(owner_user_id, '') = ? AND archived_at IS NULL AND id <> ?
       AND ${visibleSql(sight, 'sequences', 'sequences')}`,
    [name, owner ?? '', exceptId],
    409,
    'A sequence with that name already exists.',
  );
}

function values(input: z.infer<z.ZodObject<typeof settings>>) {
  if (input.windowEnd <= input.windowStart) {
    throw new AppError(400, 'The send window must end after it starts');
  }
  return {
    name: input.name,
    daily_limit: input.dailyLimit,
    send_window_start: input.windowStart,
    send_window_end: input.windowEnd,
    business_days_only: input.businessDaysOnly ? 1 : 0,
  };
}

export const sequenceCreate = defineCommand({
  schema: z.strictObject({ ...settings, scope: z.enum(['shared', 'personal']) }),
  roles: WRITERS,
  handler: ({ db, actor, input, now, sight }) => {
    if (input.scope === 'shared' && !isManager(actor)) {
      throw new AppError(403, 'Only admins and managers create shared sequences');
    }
    const owner = input.scope === 'personal' ? actor.id : null;
    requireFreeName(db, sight, owner, input.name);
    const id = insertRow(db, TABLE, now, {
      ...values(input),
      scope: input.scope,
      owner_user_id: owner,
      created_by: actor.id,
    });
    return reload(db, TABLE, 'sequence', id, null);
  },
});

/**
 * Steps cannot change while anyone is in the sequence: what was promised to them stays true. This
 * counts every enrollment, including another team's (the sequence itself was already checked), and
 * the refusal names no one.
 */
function requireNoOpenEnrollments(db: DatabaseSync, sequenceId: string): void {
  refuseIf(
    db,
    `SELECT ${SIGHT_CHECKED} 1 FROM sequence_enrollments WHERE sequence_id = ? AND status IN ('active', 'paused')`,
    [sequenceId],
    409,
    'People are still in this sequence. Unenroll them or archive the sequence first.',
  );
}

export const sequenceUpdate = defineCommand({
  schema: z.strictObject({ id: idField, ...settings }),
  roles: WRITERS,
  currentVersion: versionOf(TABLE),
  handler: ({ db, actor, input, now, sight }) => {
    const before = ownSequence(db, actor, input.id);
    requireFreeName(db, sight, before.owner_user_id, input.name, input.id);
    updateRow(db, TABLE, input.id, now, values(input));
    return reload(db, TABLE, 'sequence', input.id, before);
  },
});

function setArchived(archive: boolean) {
  return defineCommand({
    schema: z.strictObject({ id: idField }),
    roles: WRITERS,
    currentVersion: versionOf(TABLE),
    handler: ({ db, actor, input, now }) => {
      const before = ownSequence(db, actor, input.id);
      updateRow(db, TABLE, input.id, now, { archived_at: archive ? now : null });
      return reload(db, TABLE, 'sequence', input.id, before);
    },
  });
}

/** A shared sequence may use shared templates only; a personal one also its owner's. */
function requireUsableTemplate(db: DatabaseSync, sequence: SequenceRow, templateId: string) {
  const template = findRow<TemplateRow>(db, 'email_templates', templateId);
  const visible =
    template &&
    (template.scope === 'shared'
      ? true
      : sequence.scope === 'personal' && template.owner_user_id === sequence.owner_user_id);
  if (!visible || template.archived_at) {
    throw new AppError(
      400,
      'Choose a template that is not archived and that everyone using the sequence can see',
    );
  }
}

const stepFields = {
  templateId: idField,
  delayBusinessDays: z.number().int().min(0).max(60),
  stopOnReply: z.boolean().default(true),
};

function requireDelay(position: number, delay: number): void {
  if (position > 1 && delay < 1) {
    throw new AppError(400, 'Only the first step may send on the day of enrollment');
  }
}

export const sequenceStepAdd = defineCommand({
  schema: z.strictObject({ sequenceId: idField, ...stepFields }),
  roles: WRITERS,
  handler: ({ db, actor, input, now }) => {
    const sequence = ownSequence(db, actor, input.sequenceId);
    requireNoOpenEnrollments(db, sequence.id);
    requireUsableTemplate(db, sequence, input.templateId);
    const last = db
      .prepare(
        `SELECT ${SIGHT_CHECKED} coalesce(max(position), 0) AS n FROM sequence_steps WHERE sequence_id = ?`,
      )
      .get(sequence.id) as { n: number };
    requireDelay(last.n + 1, input.delayBusinessDays);
    const id = insertRow(db, STEPS, now, {
      sequence_id: sequence.id,
      position: last.n + 1,
      delay_business_days: input.delayBusinessDays,
      template_id: input.templateId,
      stop_on_reply: input.stopOnReply ? 1 : 0,
    });
    return reload(db, STEPS, 'sequence_step', id, null);
  },
});

function ownStep(db: DatabaseSync, actor: Actor, id: string) {
  const step = requireRow<StepRow>(db, STEPS, id, 'Step');
  const sequence = ownSequence(db, actor, step.sequence_id);
  requireNoOpenEnrollments(db, sequence.id);
  return { step, sequence };
}

export const sequenceStepUpdate = defineCommand({
  schema: z.strictObject({ id: idField, ...stepFields }),
  roles: WRITERS,
  currentVersion: versionOf(STEPS),
  handler: ({ db, actor, input, now }) => {
    const { step, sequence } = ownStep(db, actor, input.id);
    requireUsableTemplate(db, sequence, input.templateId);
    requireDelay(step.position, input.delayBusinessDays);
    updateRow(db, STEPS, input.id, now, {
      template_id: input.templateId,
      delay_business_days: input.delayBusinessDays,
      stop_on_reply: input.stopOnReply ? 1 : 0,
    });
    return reload(db, STEPS, 'sequence_step', input.id, step);
  },
});

export const sequenceStepMove = defineCommand({
  schema: z.strictObject({ id: idField, direction: z.enum(['up', 'down']) }),
  roles: WRITERS,
  currentVersion: versionOf(STEPS),
  handler: ({ db, actor, input, now }) => {
    const { step } = ownStep(db, actor, input.id);
    const other = db
      .prepare(
        `SELECT ${SIGHT_CHECKED} * FROM sequence_steps WHERE sequence_id = ? AND position ${input.direction === 'up' ? '<' : '>'} ?
         ORDER BY position ${input.direction === 'up' ? 'DESC' : 'ASC'} LIMIT 1`,
      )
      .get(step.sequence_id, step.position) as StepRow | undefined;
    if (!other) {
      throw new AppError(400, 'That step cannot move further');
    }
    const demoted = step.position < other.position ? step : other;
    requireDelay(demoted.position === 1 ? 2 : 1, demoted.delay_business_days);
    updateRow(db, STEPS, step.id, now, { position: other.position });
    updateRow(db, STEPS, other.id, now, { position: step.position });
    return reload(db, STEPS, 'sequence_step', step.id, step);
  },
});

export const sequenceStepRemove = defineCommand({
  schema: z.strictObject({ id: idField }),
  roles: WRITERS,
  currentVersion: versionOf(STEPS),
  handler: ({ db, actor, input }) => {
    const { step } = ownStep(db, actor, input.id);
    refuseIf(
      db,
      `SELECT ${SIGHT_CHECKED} 1 FROM sequence_sends WHERE step_id = ?`,
      [step.id],
      409,
      'This step has been sent to someone. Archive the sequence and make a new one.',
    );
    db.prepare(`DELETE ${SIGHT_CHECKED} FROM sequence_steps WHERE id = ?`).run(step.id);
    db.prepare(
      `UPDATE ${SIGHT_CHECKED} sequence_steps SET position = position - 1 WHERE sequence_id = ? AND position > ?`,
    ).run(step.sequence_id, step.position);
    return {
      recordType: 'sequence_step',
      recordId: step.id,
      before: step,
      after: null,
      result: { id: step.id, version: step.version },
    };
  },
});

export const sequenceCommands = {
  ...holidayCommands,
  'sequence.create': sequenceCreate,
  'sequence.update': sequenceUpdate,
  'sequence.archive': setArchived(true),
  'sequence.restore': setArchived(false),
  'sequenceStep.add': sequenceStepAdd,
  'sequenceStep.update': sequenceStepUpdate,
  'sequenceStep.move': sequenceStepMove,
  'sequenceStep.remove': sequenceStepRemove,
};
