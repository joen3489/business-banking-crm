import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { visibleSql } from '../../auth/scope.ts';
import { sightOf } from '../../auth/sight.ts';
import type { Sight } from '../../auth/sight.ts';
import { addDays } from '../../domain/key-dates.ts';
import { mondayOf } from '../../domain/forecast.ts';
import { formatTileDollars } from '../../money.ts';
import type { StatTile } from './layout-widgets.ts';
import { openDealTotals, wonThisMonth } from './today-deals.ts';

function activitiesThisWeek(db: DatabaseSync, sight: Sight, kind: string, today: string): number {
  const monday = mondayOf(today);
  const row = db
    .prepare(
      `SELECT count(*) AS n FROM activities a
       WHERE ${visibleSql(sight, 'activities', 'a')} AND a.hidden_at IS NULL AND a.kind = ?
         AND substr(a.occurred_at, 1, 10) >= ? AND substr(a.occurred_at, 1, 10) < ?`,
    )
    .get(kind, monday, addDays(monday, 7)) as { n: number };
  return row.n;
}

export const WEIGHTED_HINT = 'Amount × chance to close';

/**
 * The team's figures: every open deal the viewer can see (the population of the Team pipeline
 * card, including unassigned deals), and calls and meetings logged this week on work they can see.
 */
export function teamTiles(db: DatabaseSync, actor: Actor, today: string): StatTile[] {
  const sight = sightOf(db, actor);
  const open = openDealTotals(db, sight);
  const won = wonThisMonth(db, sight, null, today);
  return [
    {
      label: 'Open deals',
      value: open.count,
      note: formatTileDollars(open.amount),
      href: '/deals',
    },
    { label: 'Weighted pipeline', value: formatTileDollars(open.weighted), hint: WEIGHTED_HINT },
    { label: 'Won this month', value: won.count, note: `${formatTileDollars(won.amount)} closed` },
    { label: 'Calls this week', value: activitiesThisWeek(db, sight, 'call', today) },
    { label: 'Meetings this week', value: activitiesThisWeek(db, sight, 'meeting', today) },
  ];
}
