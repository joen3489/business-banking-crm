import { referralOutDealSql } from '../domain/relationships.ts';
import { visibleSql } from '../auth/scope.ts';
import { sightOf } from '../auth/sight.ts';
import type { Sight } from '../auth/sight.ts';
import { addDays } from '../domain/key-dates.ts';
import { activityTrendChart } from '../charts/weeks.ts';
import { callTypeSection } from './activity-call-types.ts';
import { teamClause } from './team.ts';
import { weekStart } from './relative-dates.ts';
import type { Cell, ReportContext, Section } from './table.ts';
import { dateText } from '../domain/time-format.ts';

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
  prospects_worked: number;
  new_pipeline: number;
  referrals_sent: number;
};

const MEASURES = [
  ['call', 'calls'],
  ['meeting', 'meetings'],
  ['email', 'emails'],
  ['note', 'notes'],
  ['tasks_done', 'tasks_done'],
  ['deals_created', 'deals_created'],
  ['deals_won', 'deals_won'],
  ['prospects_worked', 'prospects_worked'],
  ['new_pipeline', 'new_pipeline'],
  ['referrals_sent', 'referrals_sent'],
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

/** Only bankers whose home team the viewer can see; a walled team's people are not listed. */
function usersInSight(sight: Sight): string {
  if (sight.all) {
    return '';
  }
  const units = sight.unitIds.map((id) => `'${id}'`).join(', ');
  return `AND u.unit_id IN (${units || "''"})`;
}

/** Counts per banker and measure over the half-open range ?1 <= value < ?2, in one pass. */
function countsSql(context: ReportContext, sight: Sight): string {
  const [activities, tasks, deals] = ['activities', 'tasks', 'deals'].map((table) =>
    seen(context, sight, table),
  );
  const listTeam = teamClause(context.db, context.filters.teamId, 'pl');
  const referral = referralOutDealSql('deals');
  const prospects = `${visibleSql(sight, 'prospect_entries', 'pe')}${listTeam ? ` AND ${listTeam}` : ''}`;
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
      WHERE created_at >= ?1 AND created_at < ?2 AND ${deals} AND NOT ${referral}
      GROUP BY created_by
    UNION ALL
    SELECT owner_id, 'deals_won', count(*) FROM deals
      WHERE status = 'won' AND closed_on >= ?1 AND closed_on < ?2 AND ${deals} AND NOT ${referral}
      GROUP BY owner_id
    UNION ALL
    SELECT created_by, 'referrals_sent', count(*) FROM deals
      WHERE created_at >= ?1 AND created_at < ?2 AND ${deals} AND ${referral} GROUP BY created_by
    UNION ALL
    SELECT pl.owner_user_id, 'prospects_worked', count(*) FROM prospect_entries pe
      JOIN prospect_lists pl ON pl.id = pe.list_id
      WHERE pe.status <> 'new' AND pe.updated_at >= ?1 AND pe.updated_at < ?2 AND ${prospects}
      GROUP BY pl.owner_user_id
    UNION ALL
    SELECT created_by, 'new_pipeline', coalesce(sum(amount_cents), 0) FROM deals
      WHERE created_at >= ?1 AND created_at < ?2 AND ${deals} AND NOT ${referral}
      GROUP BY created_by
  )
  SELECT u.id, u.display_name,
    ${MEASURE_COLUMNS}
  FROM users u LEFT JOIN counts c ON c.user_id = u.id
  WHERE u.status <> 'disabled' AND u.role <> 'analyst' ${usersInSight(sight)}`;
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

const WEEKS = 8;

/** A count that links to the matching list; zero stays plain text. */
function counted(count: number, href: string): Cell {
  return count > 0 ? { text: String(count), href } : count;
}

function activitiesHref(banker: BankerCounts, kind: string, context: ReportContext): string {
  const query = new URLSearchParams({
    kind,
    owner: banker.id,
    from: context.filters.from,
    to: context.filters.to,
  });
  return `/activities?${query.toString()}`;
}

function referralsHref(banker: BankerCounts): string {
  return `/deals?${new URLSearchParams({ kind: 'referral', status: 'all', owner: banker.id }).toString()}`;
}

function bankerRow(banker: BankerCounts, context: ReportContext): Cell[] {
  const tasksHref = `/tasks?${new URLSearchParams({ tab: 'done', owner: banker.id }).toString()}`;
  return [
    banker.display_name,
    counted(banker.calls, activitiesHref(banker, 'call', context)),
    counted(banker.meetings, activitiesHref(banker, 'meeting', context)),
    counted(banker.emails, activitiesHref(banker, 'email', context)),
    counted(banker.notes, activitiesHref(banker, 'note', context)),
    counted(banker.tasks_done, tasksHref),
    banker.deals_created,
    banker.deals_won,
    banker.prospects_worked,
    { cents: banker.new_pipeline },
    counted(banker.referrals_sent, referralsHref(banker)),
  ];
}

/** Activities logged per banker in each of the last eight weeks (Monday to Sunday). */
function weeklyTrend(context: ReportContext, bankers: BankerCounts[]): Section {
  const start = addDays(weekStart(context.today), -7 * (WEEKS - 1));
  const sight = sightOf(context.db, context.actor);
  const rows = context.db
    .prepare(
      `SELECT created_by AS user_id,
              CAST((julianday(substr(occurred_at, 1, 10)) - julianday(?1)) / 7 AS INTEGER) AS week,
              count(*) AS total
       FROM activities
       WHERE hidden_at IS NULL AND occurred_at >= ?1 AND occurred_at < ?2
         AND ${seen(context, sight, 'activities')}
       GROUP BY created_by, week`,
    )
    .all(start, addDays(start, 7 * WEEKS)) as Array<{
    user_id: string;
    week: number;
    total: number;
  }>;
  const weeks = Array.from({ length: WEEKS }, (_unused, index) => addDays(start, index * 7));
  return {
    slug: 'weekly',
    title: 'Weekly trend, last 8 weeks',
    chart: activityTrendChart(context.db, {
      sight,
      today: context.today,
      teamId: context.filters.teamId,
      userIds: bankers.map((banker) => banker.id),
    }),
    headers: ['Banker', ...weeks.map((week) => `Week of ${dateText(week)}`)],
    rows: bankers.map((banker): Cell[] => [
      banker.display_name,
      ...weeks.map((_week, index) =>
        rows
          .filter((row) => row.user_id === banker.id && row.week === index)
          .reduce((sum, row) => sum + row.total, 0),
      ),
    ]),
    numeric: weeks.map((_week, index) => index + 2),
    empty: 'No bankers to report on.',
  };
}

export function activitySections(context: ReportContext): Section[] {
  const bankers = bankerCounts(context);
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
        'Prospects worked',
        'New pipeline',
        'Referrals sent',
      ],
      rows: bankers.map((banker) => bankerRow(banker, context)),
      numeric: [2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
      empty: 'No bankers to report on.',
    },
    callTypeSection(context, bankers),
    weeklyTrend(context, bankers),
  ];
}
