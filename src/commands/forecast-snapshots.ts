import { z } from 'zod';
import type { Actor } from '../auth/actor.ts';
import { SIGHT_CHECKED } from '../auth/scope.ts';
import { mondayOf } from '../domain/forecast.ts';
import { AppError } from '../errors.ts';
import { defineCommand } from './gateway.ts';
import type { CommandRegistry } from './gateway.ts';
import { isoDate } from './shared.ts';

export const FORECAST_ACTOR: Actor = {
  id: 'system:forecast',
  name: 'Forecast snapshots',
  role: 'admin',
  via: 'system:forecast',
};

/** Saves one row per open deal for the week holding `today`; deals already saved are left alone. */
const snapshot = defineCommand({
  schema: z.strictObject({ today: isoDate }),
  roles: ['admin'],
  handler: ({ db, actor, input, now }) => {
    if (actor.id !== FORECAST_ACTOR.id) {
      throw new AppError(403, 'Only the weekly forecast run saves snapshots');
    }
    const weekOf = mondayOf(input.today);
    const saved = db
      .prepare(
        `${SIGHT_CHECKED} INSERT OR IGNORE INTO deal_snapshots
           (week_of, deal_id, unit_id, owner_id, stage_id, amount_cents, probability_bps,
            forecast_category, expected_close_on, created_at)
         SELECT ?, id, unit_id, owner_id, stage_id, amount_cents, probability_bps,
                forecast_category, expected_close_on, ?
         FROM deals WHERE status = 'open'`,
      )
      .run(weekOf, now);
    const result = { weekOf, saved: Number(saved.changes) };
    return {
      recordType: 'forecast_snapshot',
      recordId: weekOf,
      before: null,
      after: result,
      result,
    };
  },
});

export const forecastSnapshotCommands: CommandRegistry = { 'forecast.snapshot': snapshot };
