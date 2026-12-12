import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { periodEndOf, periodStartOf, GOAL_METRICS } from '../domain/forecast.ts';
import { AppError } from '../errors.ts';
import { defineCommand, runNested } from './gateway.ts';
import type { AuditEntry, CommandRegistry, HandlerContext } from './gateway.ts';
import { MANAGERS, idField, isoDate } from './shared.ts';

const MOST_CELLS = 500;

const cell = z.strictObject({
  ownerType: z.enum(['user', 'unit']),
  ownerId: idField,
  metric: z.enum(GOAL_METRICS),
  target: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  /** The version the manager saw; absent for a target that did not exist. */
  expectedVersion: z.number().int().positive().optional(),
});

const gridInput = z.strictObject({
  period: z.enum(['month', 'quarter']),
  periodStart: isoDate,
  cells: z.array(cell).min(1).max(MOST_CELLS),
});

const copyInput = z.strictObject({
  period: z.enum(['month', 'quarter']),
  periodStart: isoDate,
});

type Steps = { entries: AuditEntry[]; context: HandlerContext<unknown> };

/** Runs `goal.set` inside this command's transaction and keeps its audit entry. */
function setGoal(steps: Steps, input: Record<string, unknown>, version?: number): string {
  const { db, actor, now, registry } = steps.context;
  const done = runNested(db, actor, 'goal.set', registry!, input, version, now);
  steps.entries.push({
    recordType: done.recordType,
    recordId: done.recordId,
    before: done.before,
    after: done.after,
  });
  return done.recordId;
}

function finish(steps: Steps, none: string) {
  const [first, ...rest] = steps.entries;
  if (!first) {
    throw new AppError(400, none);
  }
  return {
    ...first,
    result: { id: first.recordId, version: 1, changed: steps.entries.length },
    related: rest,
  };
}

type GoalKey = {
  ownerType: string;
  ownerId: string;
  period: string;
  periodStart: string;
  metric: string;
};

function currentTarget(db: DatabaseSync, input: GoalKey): number | undefined {
  const row = db
    .prepare(
      `SELECT target FROM goals WHERE owner_type = ? AND owner_id = ? AND period = ?
         AND period_start = ? AND metric = ? AND product IS NULL`,
    )
    .get(input.ownerType, input.ownerId, input.period, input.periodStart, input.metric) as
    { target: number } | undefined;
  return row?.target;
}

/** Every changed cell of the grid is a `goal.set`; one stale or refused cell undoes the whole save. */
const saveGrid = defineCommand({
  schema: gridInput,
  roles: MANAGERS,
  handler: (context) => {
    const { db, input } = context;
    const steps: Steps = { entries: [], context: context as HandlerContext<unknown> };
    const periodStart = periodStartOf(input.period, input.periodStart);
    for (const item of input.cells) {
      const { expectedVersion, ...values } = item;
      const set = { ...values, period: input.period, periodStart };
      if (currentTarget(db, set) !== item.target) {
        setGoal(steps, set, expectedVersion);
      }
    }
    return finish(steps, 'No target was changed');
  },
});

/** Copies the period's targets in the manager's line to the next period, leaving any already set. */
const copyForward = defineCommand({
  schema: copyInput,
  roles: MANAGERS,
  handler: (context) => {
    const { db, input, sight } = context;
    const steps: Steps = { entries: [], context: context as HandlerContext<unknown> };
    const start = periodStartOf(input.period, input.periodStart);
    const next = periodEndOf(input.period, start);
    const goals = db
      .prepare('SELECT * FROM goals WHERE period = ? AND period_start = ? ORDER BY id')
      .all(input.period, start) as Array<
      Record<string, string | number | null> & { unit_id: string }
    >;
    for (const goal of goals) {
      const inLine = sight.manages === 'all' || sight.manages.includes(goal.unit_id);
      const target = {
        ownerType: goal.owner_type,
        ownerId: goal.owner_id,
        period: input.period,
        periodStart: next,
        metric: goal.metric,
        product: goal.product,
        target: goal.target,
      };
      const held = db
        .prepare(
          `SELECT 1 FROM goals WHERE owner_type = ? AND owner_id = ? AND period = ?
             AND period_start = ? AND metric = ? AND COALESCE(product, '') = ?`,
        )
        .get(goal.owner_type, goal.owner_id, input.period, next, goal.metric, goal.product ?? '');
      if (inLine && !held) {
        setGoal(steps, target);
      }
    }
    return finish(steps, 'There are no targets to copy, or the next period already has them');
  },
});

export const goalGridCommands: CommandRegistry = {
  'goal.saveGrid': saveGrid,
  'goal.copyForward': copyForward,
};
