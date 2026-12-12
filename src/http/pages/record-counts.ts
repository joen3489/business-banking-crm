import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { SIGHT_CHECKED, visibleSql } from '../../auth/scope.ts';
import { sightOf } from '../../auth/sight.ts';
import { DEAL_CONTACTS_SQL } from './deal-data.ts';
import { openTasksFor } from './task-data.ts';
import type { TaskTarget } from './task-data.ts';

/** How many rows each list section of a record page holds, counted over what the viewer can see. */
export type SectionCounts = Partial<Record<'people' | 'deals' | 'loans' | 'tasks', number>>;

function countOf(db: DatabaseSync, sql: string, ...params: string[]): number {
  return (db.prepare(sql).get(...params) as { n: number }).n;
}

function loansWhere(db: DatabaseSync, actor: Actor, where: string, id: string): number {
  const visible = visibleSql(sightOf(db, actor), 'loans', 'l');
  return countOf(db, `SELECT count(*) AS n FROM loans l WHERE ${where} AND ${visible}`, id);
}

function openTasks(db: DatabaseSync, actor: Actor, target: TaskTarget, id: string): number {
  return openTasksFor(db, sightOf(db, actor), target, id).length;
}

export function companyCounts(db: DatabaseSync, actor: Actor, id: string): SectionCounts {
  const visible = visibleSql(sightOf(db, actor), 'deals', 'd');
  return {
    people: countOf(
      db,
      'SELECT count(*) AS n FROM company_contacts WHERE company_id = ? AND ended_on IS NULL',
      id,
    ),
    deals: countOf(
      db,
      `SELECT count(*) AS n FROM deals d WHERE d.company_id = ? AND ${visible}`,
      id,
    ),
    loans: loansWhere(db, actor, 'l.borrower_company_id = ?', id),
    tasks: openTasks(db, actor, 'companyId', id),
  };
}

export function contactCounts(db: DatabaseSync, actor: Actor, id: string): SectionCounts {
  const visible = visibleSql(sightOf(db, actor), 'deals', 'd');
  const deals = countOf(
    db,
    `SELECT count(*) AS n FROM deals d WHERE (d.primary_contact_id = ?1
       OR d.id IN (SELECT deal_id FROM deal_contacts WHERE contact_id = ?1)) AND ${visible}`,
    id,
  );
  const guaranteed = 'l.id IN (SELECT loan_id FROM loan_guarantors WHERE contact_id = ?)';
  return {
    deals,
    loans: loansWhere(db, actor, guaranteed, id),
    tasks: openTasks(db, actor, 'contactId', id),
  };
}

/** The deal's id must already have passed the sight check, as the deal page does. */
export function dealCounts(db: DatabaseSync, actor: Actor, id: string): SectionCounts {
  return {
    people: countOf(
      db,
      `SELECT ${SIGHT_CHECKED} count(*) AS n FROM (${DEAL_CONTACTS_SQL})`,
      id,
      id,
    ),
    loans: loansWhere(db, actor, 'l.deal_id = ?', id),
    tasks: openTasks(db, actor, 'dealId', id),
  };
}
