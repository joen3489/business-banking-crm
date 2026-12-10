import { periodStartOf } from '../domain/forecast.ts';
import type { PeriodKind } from '../domain/forecast.ts';
import type { GoalRow } from './progress.ts';

/** What identifies a target: its owner, period, metric and product. */
export type GoalKey = {
  ownerType: string;
  ownerId: string;
  period: PeriodKind;
  periodStart: string;
  metric: string;
  product: string;
};

function keyText(key: GoalKey): string {
  const start = periodStartOf(key.period, key.periodStart);
  return [key.ownerType, key.ownerId, key.period, start, key.metric, key.product].join('|');
}

function keyOf(goal: GoalRow): GoalKey {
  return {
    ownerType: goal.owner_type,
    ownerId: goal.owner_id,
    period: goal.period,
    periodStart: goal.period_start,
    metric: goal.metric,
    product: goal.product ?? '',
  };
}

/**
 * The versions of the targets a manager saw when the form was drawn, as `key=version` pairs. The
 * set form carries them so saving over a target someone else changed since answers 409.
 */
export function encodeVersions(goals: readonly GoalRow[]): string {
  return goals.map((goal) => `${keyText(keyOf(goal))}=${goal.version}`).join(';');
}

/** The version the form saw for this target, or undefined when it saw none. */
export function seenVersion(encoded: string, key: GoalKey): number | undefined {
  const wanted = `${keyText(key)}=`;
  const found = encoded.split(';').find((pair) => pair.startsWith(wanted));
  return found ? Number(found.slice(wanted.length)) : undefined;
}
