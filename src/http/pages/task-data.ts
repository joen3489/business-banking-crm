import type { DatabaseSync } from 'node:sqlite';
import { visibleSql } from '../../auth/scope.ts';
import type { Sight } from '../../auth/sight.ts';
import { activeChoices } from '../../domain/choices.ts';
import { ownerFilter } from './filters.ts';
import { TASK_TYPES } from '../../domain/vocab.ts';
import { addDays } from '../../domain/key-dates.ts';

export type TaskListRow = {
  id: string;
  unit_id: string;
  version: number;
  title: string;
  type: string;
  priority: string;
  status: string;
  owner_id: string | null;
  /** "Unassigned" for a task with no owner (a stage task on an unassigned deal). */
  owner_name: string;
  created_by: string;
  creator_name: string | null;
  due_on: string | null;
  completed_at: string | null;
  notes: string | null;
  company_id: string | null;
  company_name: string | null;
  contact_id: string | null;
  contact_name: string | null;
  deal_id: string | null;
  deal_name: string | null;
  loan_id: string | null;
  loan_number: string | null;
  referral_source_id: string | null;
  referral_source_name: string | null;
};

/**
 * A task with its owner, creator and the names of the records it links to. Hidden tasks drop out
 * (the sight check rides on the team join so every caller's WHERE clause stays its own), and a
 * linked deal or loan the viewer cannot see comes back as no link at all.
 */
export function taskSelect(sight: Sight): string {
  return `SELECT t.id, t.unit_id, t.version, t.title, t.type, t.priority, t.status,
    t.owner_id, coalesce(u.display_name, 'Unassigned') AS owner_name, t.created_by, cr.display_name AS creator_name,
    t.due_on, t.completed_at, t.notes, t.company_id, c.legal_name AS company_name,
    t.contact_id, k.display_name AS contact_name, d.id AS deal_id, d.name AS deal_name,
    l.id AS loan_id, l.loan_number, rs.id AS referral_source_id, rs.name AS referral_source_name
  FROM tasks t
  JOIN units tu ON tu.id = t.unit_id AND ${visibleSql(sight, 'tasks', 't')}
  LEFT JOIN users u ON u.id = t.owner_id
  LEFT JOIN users cr ON cr.id = t.created_by
  LEFT JOIN companies c ON c.id = t.company_id
  LEFT JOIN contacts k ON k.id = t.contact_id
  LEFT JOIN deals d ON d.id = t.deal_id AND ${visibleSql(sight, 'deals', 'd')}
  LEFT JOIN loans l ON l.id = t.loan_id AND ${visibleSql(sight, 'loans', 'l')}
  LEFT JOIN referral_sources rs ON rs.id = t.referral_source_id`;
}

/** Soonest due first, undated last, then the most urgent. */
export const OPEN_ORDER = `ORDER BY t.due_on IS NULL, t.due_on,
  CASE t.priority WHEN 'high' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END, t.created_at, t.id`;

export const TASK_TABS = [
  ['mine', 'Mine'],
  ['team', 'Team'],
  ['created', 'Created by me'],
  ['done', 'Done (30 days)'],
] as const;

export type TaskTab = (typeof TASK_TABS)[number][0];
export type TaskFilters = { tab: TaskTab; type: string; priority: string; owner: string };

/** Reads the tab and filters from a URL's query; unknown values fall back to the defaults. */
export function taskFilters(params: URLSearchParams): TaskFilters {
  const tab = params.get('tab') ?? '';
  const type = params.get('type') ?? '';
  const priority = params.get('priority') ?? '';
  const known = TASK_TABS.some(([key]) => key === tab);
  return {
    tab: known ? (tab as TaskTab) : 'mine',
    type: activeChoices(TASK_TYPES).some(([key]) => key === type) ? type : '',
    priority: ['low', 'normal', 'high'].includes(priority) ? priority : '',
    // The Done tab shows your own work unless another owner is chosen.
    owner: params.get('owner') ?? (tab === 'done' ? 'mine' : ''),
  };
}

const TAB_CONDITIONS: Record<TaskTab, string> = {
  mine: "t.status = 'open' AND t.owner_id = ?",
  team: "t.status = 'open'",
  created: "t.status = 'open' AND t.created_by = ?",
  done: "t.status = 'done' AND t.completed_at >= ?",
};

export function listTasks(
  db: DatabaseSync,
  filters: TaskFilters,
  sight: Sight,
  today: string,
): TaskListRow[] {
  const actorId = sight.userId;
  const where = [TAB_CONDITIONS[filters.tab]];
  const params: string[] = [];
  if (filters.tab === 'mine' || filters.tab === 'created') {
    params.push(actorId);
  } else if (filters.tab === 'done') {
    params.push(addDays(today, -30));
  }
  const add = (clause: string, ...values: string[]) => {
    where.push(clause);
    params.push(...values);
  };
  if (filters.type) {
    add('t.type = ?', filters.type);
  }
  if (filters.priority) {
    add('t.priority = ?', filters.priority);
  }
  const owner = ownerFilter('t.owner_id', filters.owner, actorId);
  if (owner) {
    add(owner.sql, ...owner.params);
  }
  const order = filters.tab === 'done' ? 'ORDER BY t.completed_at DESC, t.id' : OPEN_ORDER;
  return db
    .prepare(`${taskSelect(sight)} WHERE ${where.join(' AND ')} ${order}`)
    .all(...params) as TaskListRow[];
}

export type DueGroup = { label: string; tasks: TaskListRow[] };

/** Splits tasks into Overdue, Today, This week (the next 7 days), Later and No date; empty groups are dropped. */
export function groupByDue(tasks: TaskListRow[], today: string): DueGroup[] {
  const weekEnd = addDays(today, 7);
  const groups: DueGroup[] = [
    { label: 'Overdue', tasks: [] },
    { label: 'Today', tasks: [] },
    { label: 'This week', tasks: [] },
    { label: 'Later', tasks: [] },
    { label: 'No date', tasks: [] },
  ];
  for (const task of tasks) {
    const due = task.due_on;
    const index = !due ? 4 : due < today ? 0 : due === today ? 1 : due <= weekEnd ? 2 : 3;
    groups[index]!.tasks.push(task);
  }
  return groups.filter((group) => group.tasks.length > 0);
}

export type TaskTarget = 'companyId' | 'contactId' | 'dealId' | 'loanId' | 'referralSourceId';

/** A record's open tasks; a company's also include the tasks of the deals the viewer can see. */
export function openTasksFor(
  db: DatabaseSync,
  sight: Sight,
  target: TaskTarget,
  id: string,
): TaskListRow[] {
  const clauses: Record<TaskTarget, string> = {
    companyId: `(t.company_id = ? OR t.deal_id IN (SELECT sd.id FROM deals sd
      WHERE sd.company_id = ? AND ${visibleSql(sight, 'deals', 'sd')}))`,
    contactId: 't.contact_id = ?',
    dealId: 't.deal_id = ?',
    loanId: 't.loan_id = ?',
    referralSourceId: 't.referral_source_id = ?',
  };
  const params = target === 'companyId' ? [id, id] : [id];
  return db
    .prepare(`${taskSelect(sight)} WHERE t.status = 'open' AND ${clauses[target]} ${OPEN_ORDER}`)
    .all(...params) as TaskListRow[];
}

/** One task, or undefined when it does not exist or sits in a team the viewer cannot see. */
export function loadTask(db: DatabaseSync, sight: Sight, id: string): TaskListRow | undefined {
  return db.prepare(`${taskSelect(sight)} WHERE t.id = ?`).get(id) as TaskListRow | undefined;
}
