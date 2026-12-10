import { visibleSql } from '../auth/scope.ts';
import { sightOf } from '../auth/sight.ts';
import type { Sight } from '../auth/sight.ts';
import { addDays } from '../domain/key-dates.ts';
import { teamClause } from './team.ts';
import type { Cell, ReportContext, Section } from './table.ts';

type BankerCounts = {
  id: string;
  display_name: string;
  calls: number;
  meetings: number;
  emails: number;
  notes: number;
  tasks_done: number;
  deals_created: number;
  deals_won: number;
};

const MEASURES = [
  ['call', 'calls'],
  ['meeting', 'meetings'],
  ['email', 'emails'],
  ['note', 'notes'],
  ['tasks_done', 'tasks_done'],
  ['deals_created', 'deals_created'],
  ['deals_won', 'deals_won'],
];
const MEASURE_COLUMNS = MEASURES.map(
  ([measure, column]) =>
    `coalesce(sum(CASE WHEN c.measure = '${measure}' THEN c.total END), 0) AS ${column}`,
).join(',\n    ');

/** What a count covers: work the viewer sees, narrowed to the chosen team. */
function seen(context: ReportContext, sight: Sight, table: string): string {
  const team = teamClause(context.db, context.filters.teamId, table);
  return `${visibleSql(sight, table, table)}${team ? ` AND ${team}` : ''}`;
}

/** Counts per banker and measure over the half-open range ?1 <= value < ?2, in one pass. */
function countsSql(context: ReportContext, sight: Sight): string {
  const [activities, tasks, deals] = ['activities', 'tasks', 'deals'].map((table) =>
    seen(context, sight, table),
  );
  return `WITH counts(user_id, measure, total) AS (
    SELECT created_by, kind, count(*) FROM activities
      WHERE hidden_at IS NULL AND occurred_at >= ?1 AND occurred_at < ?2 AND ${activities}
      GROUP BY created_by, kind
    UNION ALL
    SELECT owner_id, 'tasks_done', count(*) FROM tasks
      WHERE status = 'done' AND completed_at >= ?1 AND completed_at < ?2 AND ${tasks}
      GROUP BY owner_id
    UNION ALL
    SELECT created_by, 'deals_created', count(*) FROM deals
      WHERE created_at >= ?1 AND created_at < ?2 AND ${deals} GROUP BY created_by
    UNION ALL
    SELECT owner_id, 'deals_won', count(*) FROM deals
      WHERE status = 'won' AND closed_on >= ?1 AND closed_on < ?2 AND ${deals} GROUP BY owner_id
  )
  SELECT u.id, u.display_name,
    ${MEASURE_COLUMNS}
  FROM users u LEFT JOIN counts c ON c.user_id = u.id
  WHERE u.status <> 'disabled' AND u.role <> 'analyst'`;
}

/** A banker's rows: themselves and everyone who shares their branch; a banker with no branch sees only themselves. */
const BRANCH_SCOPE = `AND (u.id = ?3 OR (u.branch_id IS NOT NULL
    AND u.branch_id = (SELECT branch_id FROM users WHERE id = ?3)))`;

/**
 * Counts only: how many activities of each kind a banker logged, with no subject, body or
 * recipient. Bankers see their own branch's rows; managers, admins and analysts see everyone's.
 * The `banker` filter narrows either view to one person.
 */
function bankerCounts(context: ReportContext): BankerCounts[] {
  const { db, actor, filters, params } = context;
  const until = addDays(filters.to, 1);
  const scoped = actor.role === 'banker';
  const picked = params.get('banker') ?? '';
  const sql = `${countsSql(context, sightOf(db, actor))} ${scoped ? BRANCH_SCOPE : ''} ${picked ? 'AND u.id = ?4' : ''}
    GROUP BY u.id ORDER BY u.display_name COLLATE NOCASE, u.id`;
  const bound = [filters.from, until, scoped ? actor.id : null, picked || null];
  const used = sql.includes('?4') ? bound : bound.slice(0, scoped ? 3 : 2);
  return db.prepare(sql).all(...(used as string[])) as BankerCounts[];
}

export function activitySections(context: ReportContext): Section[] {
  const rows = bankerCounts(context).map((banker): Cell[] => [
    banker.display_name,
    banker.calls,
    banker.meetings,
    banker.emails,
    banker.notes,
    banker.tasks_done,
    banker.deals_created,
    banker.deals_won,
  ]);
  return [
    {
      slug: 'activity',
      title: 'Activity by banker',
      headers: [
        'Banker',
        'Calls',
        'Meetings',
        'Emails logged',
        'Notes',
        'Tasks completed',
        'Deals created',
        'Deals won',
      ],
      rows,
      numeric: [2, 3, 4, 5, 6, 7, 8],
      empty: 'No bankers to report on.',
    },
  ];
}
