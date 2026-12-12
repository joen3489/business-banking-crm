import type { DatabaseSync } from 'node:sqlite';
import { visibleSql } from '../auth/scope.ts';
import type { Sight } from '../auth/sight.ts';
import { mondayOf } from '../domain/forecast.ts';
import { addDays } from '../domain/key-dates.ts';
import { dateText } from '../domain/time-format.ts';
import { teamClause } from '../reports/team.ts';
import type { Chart } from './types.ts';

export const TREND_WEEKS = 12;

export type TrendScope = {
  sight: Sight;
  today: string;
  /** Narrow to a team and its sub-teams; empty for everything the viewer sees. */
  teamId?: string;
  /** Narrow to these bankers' own logged work; omitted for everyone. */
  userIds?: readonly string[];
};

/** "Dec 7": the date without its year, for an axis. */
function shortDay(iso: string): string {
  return dateText(iso).replace(/, \d{4}$/, '');
}

/** Calls and meetings logged in each of the last 12 weeks (Monday to Sunday), as the viewer sees them. */
export function activityTrendChart(db: DatabaseSync, scope: TrendScope): Chart {
  const start = addDays(mondayOf(scope.today), -7 * (TREND_WEEKS - 1));
  const team = teamClause(db, scope.teamId, 'a');
  const users = scope.userIds
    ? `AND a.created_by IN (${scope.userIds.map(() => '?').join(', ')})`
    : '';
  const rows = db
    .prepare(
      `SELECT a.kind AS kind,
              CAST((julianday(substr(a.occurred_at, 1, 10)) - julianday(?1)) / 7 AS INTEGER) AS week,
              count(*) AS total
       FROM activities a
       WHERE a.hidden_at IS NULL AND a.kind IN ('call', 'meeting')
         AND substr(a.occurred_at, 1, 10) >= ?1 AND substr(a.occurred_at, 1, 10) < ?2
         AND ${visibleSql(scope.sight, 'activities', 'a')} ${team ? `AND ${team}` : ''} ${users}
       GROUP BY a.kind, week`,
    )
    .all(start, addDays(start, 7 * TREND_WEEKS), ...(scope.userIds ?? [])) as Array<{
    kind: string;
    week: number;
    total: number;
  }>;
  const weeks = Array.from({ length: TREND_WEEKS }, (_unused, index) => addDays(start, index * 7));
  const counts = (kind: string) =>
    weeks.map((_week, index) =>
      rows
        .filter((row) => row.kind === kind && row.week === index)
        .reduce((sum, row) => sum + row.total, 0),
    );
  return {
    kind: 'lines',
    title: 'Calls and meetings by week',
    description: `Calls and meetings logged in each of the 12 weeks from ${shortDay(start)}.`,
    unit: 'count',
    categoryHeading: 'Week of',
    categories: weeks.map(shortDay),
    series: [
      { name: 'Calls', values: counts('call') },
      { name: 'Meetings', values: counts('meeting') },
    ],
  };
}
