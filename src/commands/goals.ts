import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { ambientSight, requireManages } from '../auth/scope.ts';
import { SYSTEM_SIGHT, unitVisible } from '../auth/sight.ts';
import { GOAL_METRICS, allowsProduct, periodStartOf } from '../domain/forecast.ts';
import { PRODUCTS, vocabField } from '../domain/vocab.ts';
import { AppError } from '../errors.ts';
import { goalGridCommands } from './goal-grid.ts';
import { forecastSnapshotCommands } from './forecast-snapshots.ts';
import { defineCommand } from './gateway.ts';
import type { CommandRegistry } from './gateway.ts';
import {
  MANAGERS,
  findRow,
  idField,
  insertRow,
  isoDate,
  outcome,
  reload,
  requireRow,
  updateRow,
} from './shared.ts';
import type { Row } from './shared.ts';

type GoalRow = Row & { unit_id: string };
type OwnerRow = Row & { unit_id: string | null };

const goalInput = z.strictObject({
  ownerType: z.enum(['user', 'unit']),
  ownerId: idField,
  period: z.enum(['month', 'quarter']),
  // Any date inside the period; it is moved to the period's first day.
  periodStart: isoDate,
  metric: z.enum(GOAL_METRICS),
  product: vocabField(PRODUCTS).nullish(),
  target: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
});

/** The team a goal belongs to: the user's home team, or the team itself. */
function owningUnit(db: DatabaseSync, ownerType: string, ownerId: string): string {
  if (ownerType === 'unit') {
    return requireRow<Row>(db, 'units', ownerId, 'Team').id;
  }
  const user = requireRow<OwnerRow>(db, 'users', ownerId, 'User');
  return user.unit_id ?? ownerId;
}

type GoalInput = z.infer<typeof goalInput>;

function findGoal(db: DatabaseSync, input: GoalInput): GoalRow | undefined {
  const product = input.product || null;
  const periodStart = periodStartOf(input.period, input.periodStart);
  return db
    .prepare(
      `SELECT * FROM goals WHERE owner_type = ? AND owner_id = ? AND period = ?
         AND period_start = ? AND metric = ? AND COALESCE(product, '') = ?`,
    )
    .get(input.ownerType, input.ownerId, input.period, periodStart, input.metric, product ?? '') as
    GoalRow | undefined;
}

/** The version of a goal the running command may see; a goal of a hidden team reads as absent. */
function visibleVersion(goal: GoalRow | undefined): number | undefined {
  return goal && unitVisible(ambientSight() ?? SYSTEM_SIGHT, goal.unit_id)
    ? Number(goal.version)
    : undefined;
}

const set = defineCommand({
  schema: goalInput,
  roles: MANAGERS,
  currentVersion: (db, input) => visibleVersion(findGoal(db, input)),
  createsWhenMissing: true,
  handler: ({ db, actor, input, now, sight }) => {
    const product = input.product || null;
    if (product && !allowsProduct(input.metric)) {
      throw new AppError(400, 'Calls and meetings cannot be set for one product');
    }
    const unitId = owningUnit(db, input.ownerType, input.ownerId);
    requireManages(sight, unitId);
    const periodStart = periodStartOf(input.period, input.periodStart);
    const existing = findGoal(db, input);
    if (existing) {
      updateRow(db, 'goals', existing.id, now, { target: input.target, unit_id: unitId });
      return reload(db, 'goals', 'goal', existing.id, existing);
    }
    const id = insertRow(db, 'goals', now, {
      unit_id: unitId,
      owner_type: input.ownerType,
      owner_id: input.ownerId,
      period: input.period,
      period_start: periodStart,
      metric: input.metric,
      product,
      target: input.target,
      created_by: actor.id,
    });
    return reload(db, 'goals', 'goal', id, null);
  },
});

const remove = defineCommand({
  schema: z.strictObject({ id: idField }),
  roles: MANAGERS,
  currentVersion: (db, input) => visibleVersion(findRow<GoalRow>(db, 'goals', input.id)),
  handler: ({ db, input, sight }) => {
    const before = findRow<GoalRow>(db, 'goals', input.id);
    if (!before || !unitVisible(sight, before.unit_id)) {
      throw new AppError(404, 'Goal not found');
    }
    requireManages(sight, before.unit_id);
    db.prepare('DELETE FROM goals WHERE id = ?').run(before.id);
    return outcome('goal', before.id, before, null);
  },
});

export const goalCommands: CommandRegistry = {
  'goal.set': set,
  'goal.remove': remove,
  ...goalGridCommands,
  ...forecastSnapshotCommands,
};
