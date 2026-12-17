import { visibleSql } from '../auth/scope.ts';
import { sightOf } from '../auth/sight.ts';
import { CALL_TYPES } from '../domain/call-types.ts';
import { addDays } from '../domain/key-dates.ts';
import { teamClause } from './team.ts';
import type { Cell, ReportContext, Section } from './table.ts';

type Banker = { id: string; display_name: string };
type TypeCount = { user_id: string; call_type: string | null; total: number };

/** Calls and meetings in the range, per banker and call type, over activities the viewer sees. */
function typeCounts(context: ReportContext): TypeCount[] {
  const { db, filters } = context;
  const team = teamClause(db, filters.teamId, 'activities');
  const seen = `${visibleSql(sightOf(db, context.actor), 'activities', 'activities')}${team ? ` AND ${team}` : ''}`;
  return db
    .prepare(
      `SELECT created_by AS user_id, call_type, count(*) AS total FROM activities
       WHERE kind IN ('call', 'meeting') AND hidden_at IS NULL
         AND occurred_at >= ? AND occurred_at < ? AND ${seen}
       GROUP BY created_by, call_type`,
    )
    .all(filters.from, addDays(filters.to, 1)) as TypeCount[];
}

/**
 * The calling program by mix: each banker's calls and meetings split by call type (prospect,
 * existing member, referral source, review), for the same bankers as the activity table.
 */
export function callTypeSection(context: ReportContext, bankers: Banker[]): Section {
  const counts = typeCounts(context);
  const keys: (string | null)[] = [...CALL_TYPES.map(([key]) => key), null];
  const rows = bankers.map((banker): Cell[] => {
    const mine = counts.filter((row) => row.user_id === banker.id);
    const cells = keys.map((key) =>
      mine.filter((row) => row.call_type === key).reduce((sum, row) => sum + row.total, 0),
    );
    return [banker.display_name, ...cells, cells.reduce((sum, value) => sum + value, 0)];
  });
  return {
    slug: 'call-types',
    title: 'Calls and meetings by type',
    headers: ['Banker', ...CALL_TYPES.map(([, label]) => label), 'Not set', 'Total'],
    note: 'A call or meeting logged with no type chosen takes it from the company: a member company is an existing member call, anything else a prospect call; a referral source call is its own type.',
    rows,
    numeric: [2, 3, 4, 5, 6, 7],
    empty: 'No bankers to report on.',
  };
}
