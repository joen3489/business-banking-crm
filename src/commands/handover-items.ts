import type { DatabaseSync } from 'node:sqlite';
import { visibleSql } from '../auth/scope.ts';
import type { Role } from '../auth/actor.ts';
import { loadSight, unitVisible } from '../auth/sight.ts';
import type { Sight } from '../auth/sight.ts';
import { tableauLockSql } from '../tableau/lock.ts';

export const HANDOVER_TYPES = [
  'deals',
  'tasks',
  'loans',
  'companies',
  'referralSources',
  'prospectLists',
  'sequences',
  'enrollments',
  'teamRoles',
] as const;
export type HandoverType = (typeof HANDOVER_TYPES)[number];
export type HandoverItem = { id: string; label: string; unitId: string | null };
export type HandoverItems = Record<HandoverType, HandoverItem[]>;

export const HANDOVER_LABELS: Record<HandoverType, string> = {
  deals: 'Open deals',
  tasks: 'Open tasks',
  loans: 'Loans (as officer)',
  companies: 'Companies (as owner)',
  referralSources: 'Referral sources (as owner)',
  prospectLists: 'Prospect lists',
  sequences: 'Personal sequences',
  enrollments: 'Active sequence enrollments',
  teamRoles: 'Relationship team places',
};

function userSight(db: DatabaseSync, userId: string): Sight {
  const user = db.prepare('SELECT role FROM users WHERE id = ?').get(userId) as { role: Role };
  return loadSight(db, { id: userId, name: '', role: user.role });
}

/** Each list: what the person holds, as `id`, a `label` and the row's team (null for the directory). */
function queries(sight: Sight): Record<HandoverType, string> {
  const seen = (table: string, alias: string) => visibleSql(sight, table, alias);
  return {
    deals: `SELECT d.id, d.name AS label, d.unit_id AS unitId FROM deals d
      WHERE d.owner_id = ? AND d.status = 'open' AND ${seen('deals', 'd')} ORDER BY d.name`,
    tasks: `SELECT t.id, t.title AS label, t.unit_id AS unitId FROM tasks t
      WHERE t.owner_id = ? AND t.status = 'open' AND ${seen('tasks', 't')} ORDER BY t.title`,
    loans: `SELECT l.id, coalesce(l.loan_number, l.id) AS label, l.unit_id AS unitId FROM loans l
      WHERE l.officer_id = ? AND l.status NOT IN ('paid_off', 'charged_off')
        AND ${seen('loans', 'l')} ORDER BY label`,
    companies: `SELECT c.id, c.legal_name AS label, NULL AS unitId FROM companies c
      WHERE c.owner_id = ? AND c.archived_at IS NULL AND NOT ${tableauLockSql('c')}
      ORDER BY c.legal_name COLLATE NOCASE`,
    referralSources: `SELECT id, name AS label, NULL AS unitId FROM referral_sources
      WHERE owner_id = ? AND active = 1 ORDER BY name COLLATE NOCASE`,
    prospectLists: `SELECT p.id, p.name AS label, p.unit_id AS unitId FROM prospect_lists p
      WHERE p.owner_user_id = ? AND p.archived_at IS NULL AND ${seen('prospect_lists', 'p')}
      ORDER BY p.name COLLATE NOCASE`,
    sequences: `SELECT s.id, s.name AS label, s.unit_id AS unitId FROM sequences s
      WHERE s.scope = 'personal' AND s.owner_user_id = ? AND s.archived_at IS NULL
        AND ${seen('sequences', 's')} ORDER BY s.name COLLATE NOCASE`,
    enrollments: `SELECT e.id, q.name || ': ' || c.display_name AS label, e.unit_id AS unitId
      FROM sequence_enrollments e JOIN sequences q ON q.id = e.sequence_id
      JOIN contacts c ON c.id = e.contact_id
      WHERE e.enrolled_by = ? AND e.status IN ('active', 'paused')
        AND ${seen('sequence_enrollments', 'e')} ORDER BY label`,
    teamRoles: `SELECT t.id, c.legal_name || ' (' || coalesce((SELECT v.label FROM choice_values v
        WHERE v.list = 'team_role' AND v.value = t.role), t.role) || ')' AS label, NULL AS unitId
      FROM company_team t JOIN companies c ON c.id = t.company_id
      WHERE t.user_id = ? AND c.archived_at IS NULL ORDER BY label`,
  };
}

/** How many of the person's companies stay with them because their manager is set in Tableau. */
export function keptForTableau(db: DatabaseSync, fromId: string): number {
  const row = db
    .prepare(
      `SELECT count(*) AS n FROM companies c
       WHERE c.owner_id = ? AND c.archived_at IS NULL AND ${tableauLockSql('c')}`,
    )
    .get(fromId) as { n: number };
  return row.n;
}

/** The receiver is already on that company's team in the same role: the place cannot move. */
function holdsSamePlace(db: DatabaseSync, teamRowId: string, toId: string): boolean {
  return Boolean(
    db
      .prepare(
        `SELECT 1 FROM company_team mine JOIN company_team theirs
           ON theirs.company_id = mine.company_id AND theirs.role = mine.role
         WHERE mine.id = ? AND theirs.user_id = ?`,
      )
      .get(teamRowId, toId),
  );
}

/** Work a manager moves only from a team in their own line (admins: every team). */
const LINE_TYPES: readonly HandoverType[] = [
  'deals',
  'loans',
  'prospectLists',
  'sequences',
  'enrollments',
];

function inLine(sight: Sight, unitId: string | null): boolean {
  return sight.manages === 'all' || !unitId || sight.manages.includes(unitId);
}

/**
 * How many deals, loans, prospect lists, sequences and enrollments the person holds that the viewer sees
 * but does not manage: they stay with the person, because the viewer may not move them.
 */
export function leftWithLeaver(db: DatabaseSync, sight: Sight, fromId: string): number {
  const sql = queries(sight);
  return LINE_TYPES.reduce((sum, type) => {
    const rows = db.prepare(sql[type]).all(fromId) as HandoverItem[];
    return sum + rows.filter((row) => !inLine(sight, row.unitId)).length;
  }, 0);
}

/**
 * What one person holds that the viewer can see. With `toId`, work the receiver could not open
 * (a task in a team they do not see) is left out: it cannot move to them. Deals, prospect lists, sequences and enrollments
 * outside the viewer's managed line are left out too: only their own team's manager moves them.
 */
export function handoverItems(
  db: DatabaseSync,
  sight: Sight,
  fromId: string,
  toId: string | null,
  only: readonly HandoverType[] = HANDOVER_TYPES,
): HandoverItems {
  const sql = queries(sight);
  const receiver = toId ? userSight(db, toId) : null;
  const items = Object.fromEntries(HANDOVER_TYPES.map((type) => [type, [] as HandoverItem[]]));
  for (const type of only) {
    const rows = db.prepare(sql[type]).all(fromId) as HandoverItem[];
    const reachable = (row: HandoverItem) =>
      (type !== 'tasks' || !receiver || !row.unitId || unitVisible(receiver, row.unitId)) &&
      (!LINE_TYPES.includes(type) || inLine(sight, row.unitId)) &&
      (type !== 'teamRoles' || !toId || !holdsSamePlace(db, row.id, toId));
    items[type] = rows.filter(reachable);
  }
  return items as HandoverItems;
}
