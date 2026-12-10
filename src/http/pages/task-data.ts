import { activeChoices } from '../../domain/choices.ts';
import type { DatabaseSync } from 'node:sqlite';
import { ownerFilter } from './filters.ts';
import { TASK_TYPES } from '../../domain/vocab.ts';
import { addDays } from '../../domain/key-dates.ts';

export type TaskListRow = {
  id: string;
  version: number;
  title: string;
  type: string;
  priority: string;
  status: string;
  owner_id: string;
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
};

/** A task with its owner, creator and the names of the records it links to. */
export const TASK_SELECT = `SELECT t.id, t.version, t.title, t.type, t.priority, t.status,
    t.owner_id, u.display_name AS owner_name, t.created_by, cr.display_name AS creator_name,
    t.due_on, t.completed_at, t.notes, t.company_id, c.legal_name AS company_name,
    t.contact_id, k.display_name AS contact_name, t.deal_id, d.name AS deal_name,
    t.loan_id, l.loan_number
  FROM tasks t
  JOIN users u ON u.id = t.owner_id
  LEFT JOIN users cr ON cr.id = t.created_by
  LEFT JOIN companies c ON c.id = t.company_id
  LEFT JOIN contacts k ON k.id = t.contact_id
  LEFT JOIN deals d ON d.id = t.deal_id
  LEFT JOIN loans l ON l.id = t.loan_id`;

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
  actorId: string,
  today: string,
): TaskListRow[] {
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
    .prepare(`${TASK_SELECT} WHERE ${where.join(' AND ')} ${order}`)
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

export type TaskTarget = 'companyId' | 'contactId' | 'dealId' | 'loanId';

const TARGET_CLAUSES: Record<TaskTarget, string> = {
  companyId: '(t.company_id = ? OR t.deal_id IN (SELECT id FROM deals WHERE company_id = ?))',
  contactId: 't.contact_id = ?',
  dealId: 't.deal_id = ?',
  loanId: 't.loan_id = ?',
};

/** A record's open tasks; a company's also include the tasks of its deals. */
export function openTasksFor(db: DatabaseSync, target: TaskTarget, id: string): TaskListRow[] {
  const params = target === 'companyId' ? [id, id] : [id];
  return db
    .prepare(`${TASK_SELECT} WHERE t.status = 'open' AND ${TARGET_CLAUSES[target]} ${OPEN_ORDER}`)
    .all(...params) as TaskListRow[];
}

export function loadTask(db: DatabaseSync, id: string): TaskListRow | undefined {
  return db.prepare(`${TASK_SELECT} WHERE t.id = ?`).get(id) as TaskListRow | undefined;
}
