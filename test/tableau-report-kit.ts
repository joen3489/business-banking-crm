import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../src/auth/actor.ts';
import { visibleSql } from '../src/auth/scope.ts';
import { sightOf } from '../src/auth/sight.ts';
import { configuredToday } from '../src/dates.ts';
import { addDays } from '../src/domain/key-dates.ts';
import { DEMO_USERS } from '../src/demo/seed-data.ts';
import { resolveObject } from '../src/reports/builder-custom.ts';
import type { BuilderDefinition } from '../src/reports/builder-definition.ts';
import { LOAN_HEADER, LOAN_VIEW, scalar, sync } from './tableau-harness.ts';
import type { Demo } from './tableau-harness.ts';

export const PRIYA = 'priya.nair@cu-demo.test';
export const TOM = 'tom.reyes@cu-demo.test';
const SPECIAL_ROW = 'SA-2001,x,Tom Reyes,"$987,654.00",9,2027-01-01';
const COMMERCIAL_ROW = 'DL-1002,x,Priya Nair,"$123,456.00",2,2027-01-01';

export function actorOf(db: DatabaseSync, key: string): Actor {
  const demoUser = DEMO_USERS.find((user) => user.key === key);
  const row = db.prepare('SELECT id FROM users WHERE email = ?').get(demoUser?.email ?? '') as {
    id: string;
  };
  return { id: row.id, name: demoUser?.name ?? '', role: demoUser?.role ?? 'banker' };
}

export async function syncAll(demo: Demo): Promise<void> {
  await sync(demo, demo.bookId);
  await sync(demo, demo.loanId, {
    [LOAN_VIEW]: [LOAN_HEADER, SPECIAL_ROW, COMMERCIAL_ROW].join('\n'),
  });
}

/** A CSV body as rows keyed by its header. */
export function table(text: string): Array<Record<string, string>> {
  const [head = [], ...rows] = text
    .trim()
    .split(/\r?\n/)
    .map((line) => line.split(','));
  return rows.map((row) => Object.fromEntries(head.map((name, index) => [name, row[index] ?? ''])));
}

export function builder(
  columns: string[],
  over: Partial<BuilderDefinition> = {},
): BuilderDefinition {
  return {
    schemaVersion: 1,
    object: 'companies',
    columns,
    filters: [],
    groupBy: null,
    groupBy2: null,
    sort: null,
    limit: 1000,
    ...over,
  };
}

export function fieldKey(db: DatabaseSync, label: string): string {
  const object = resolveObject(db, 'companies');
  return object?.fields.find((field) => field.label === label)?.key ?? '';
}

export const BALANCES: Record<string, number> = { 'SA-2001': 98_765_400, 'DL-1002': 12_345_600 };

/** What the viewer's sight lets them add up: the loans of the two demo rows that they may see. */
export function visibleBalances(demo: Demo, key: string): number {
  const sight = sightOf(demo.db, actorOf(demo.db, key));
  const sql = `SELECT l.loan_number FROM loans l WHERE l.loan_number IN ('SA-2001', 'DL-1002')
    AND ${visibleSql(sight, 'loans', 'l')}`;
  const rows = demo.db.prepare(sql).all() as Array<{ loan_number: string }>;
  return rows.reduce((total, row) => total + (BALANCES[row.loan_number] ?? 0), 0);
}

/** The activities of the last 30 days against the company that the viewer may see, counted directly. */
export function activitiesSeen(demo: Demo, key: string, companyId: string): number {
  const sight = sightOf(demo.db, actorOf(demo.db, key));
  const since = addDays(configuredToday(), -30);
  const sql = `SELECT count(DISTINCT a.id) FROM activities a JOIN activity_links al ON al.activity_id = a.id
    WHERE (al.company_id = ?1 OR al.deal_id IN (SELECT id FROM deals WHERE company_id = ?1))
      AND a.hidden_at IS NULL AND a.occurred_at >= ?2 AND ${visibleSql(sight, 'activities', 'a')}`;
  return Number(scalar(demo.db, sql, companyId, since));
}

export function dealsSeen(demo: Demo, key: string, companyId: string): number {
  const sight = sightOf(demo.db, actorOf(demo.db, key));
  const sql = `SELECT count(*) FROM deals d WHERE d.company_id = ? AND d.status = 'open'
    AND ${visibleSql(sight, 'deals', 'd')}`;
  return Number(scalar(demo.db, sql, companyId));
}

export function nameOf(demo: Demo, companyId: string): string {
  return String(scalar(demo.db, 'SELECT legal_name FROM companies WHERE id = ?', companyId));
}

export function clientRow(rows: Array<Record<string, string>>, name: string) {
  return rows.find((row) => row.Client === name);
}
