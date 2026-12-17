import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { defineCommand } from './gateway.ts';
import type { CommandRegistry } from './gateway.ts';
import { MANAGERS, insertRow, reload, updateRow } from './shared.ts';
import type { Row } from './shared.ts';

type LimitRow = Row & { limit_cents: number | null };

const limitInput = z.strictObject({
  dimension: z.enum(['family', 'industry', 'collateral']),
  groupKey: z.string().trim().min(1).max(60),
  limitCents: z
    .number()
    .int()
    .min(1, 'must be more than $0')
    .nullish()
    .transform((value) => value ?? null),
});

function existingLimit(
  db: DatabaseSync,
  dimension: string,
  groupKey: string,
): LimitRow | undefined {
  return db
    .prepare('SELECT * FROM concentration_limits WHERE dimension = ? AND group_key = ?')
    .get(dimension, groupKey) as LimitRow | undefined;
}

/**
 * A manager or admin sets (or, with no amount, clears) the board limit on one row of the concentration report.
 * The row is kept when cleared, so the audit log holds every limit it ever had.
 */
const setLimit = defineCommand({
  schema: limitInput,
  roles: MANAGERS,
  currentVersion: (db, input) => existingLimit(db, input.dimension, input.groupKey)?.version,
  createsWhenMissing: true,
  handler: ({ db, input, now }) => {
    const before = existingLimit(db, input.dimension, input.groupKey) ?? null;
    if (before) {
      updateRow(db, 'concentration_limits', before.id, now, { limit_cents: input.limitCents });
      return reload(db, 'concentration_limits', 'concentration_limit', before.id, before);
    }
    const id = insertRow(db, 'concentration_limits', now, {
      dimension: input.dimension,
      group_key: input.groupKey,
      limit_cents: input.limitCents,
    });
    return reload(db, 'concentration_limits', 'concentration_limit', id, null);
  },
});

export const concentrationLimitCommands: CommandRegistry = {
  'concentrationLimit.set': setLimit,
};
