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

function activityCount(kind: string): string {
  return `(SELECT count(*) FROM activities a
           WHERE a.created_by = u.id AND a.kind = '${kind}' AND a.hidden_at IS NULL
             AND substr(a.occurred_at, 1, 10) BETWEEN ?1 AND ?2)`;
}

const COUNTS_SQL = `SELECT u.id, u.display_name,
    ${activityCount('call')} AS calls,
    ${activityCount('meeting')} AS meetings,
    ${activityCount('email')} AS emails,
    ${activityCount('note')} AS notes,
    (SELECT count(*) FROM tasks t WHERE t.owner_id = u.id AND t.status = 'done'
       AND substr(t.completed_at, 1, 10) BETWEEN ?1 AND ?2) AS tasks_done,
    (SELECT count(*) FROM deals d WHERE d.created_by = u.id
       AND substr(d.created_at, 1, 10) BETWEEN ?1 AND ?2) AS deals_created,
    (SELECT count(*) FROM deals d WHERE d.owner_id = u.id AND d.status = 'won'
       AND d.closed_on BETWEEN ?1 AND ?2) AS deals_won
  FROM users u
  WHERE u.status <> 'disabled' AND u.role <> 'analyst'`;

/**
 * Counts only: how many activities of each kind a banker logged, with no subject, body or
 * recipient. Bankers see their own row; managers, admins and analysts see everyone's.
 */
function bankerCounts(context: ReportContext): BankerCounts[] {
  const { db, actor, filters, params } = context;
  const only = actor.role === 'banker' ? actor.id : (params.get('banker') ?? '');
  const rows = db
    .prepare(
      `${COUNTS_SQL} ${only ? 'AND u.id = ?3' : ''} ORDER BY u.display_name COLLATE NOCASE, u.id`,
    )
    .all(...(only ? [filters.from, filters.to, only] : [filters.from, filters.to]));
  return rows as BankerCounts[];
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
