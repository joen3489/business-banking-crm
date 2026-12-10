import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { sightOf } from '../src/auth/sight.ts';
import { openDatabase } from '../src/db/connection.ts';
import { likePattern, ownerFilter } from '../src/http/pages/filters.ts';
import { changesCard } from '../src/http/pages/record-changes.ts';
import { wonThisMonth } from '../src/http/pages/today-deals.ts';
import { activitySections } from '../src/reports/activity.ts';
import type { ReportContext } from '../src/reports/table.ts';
import { listDeals } from '../src/http/pages/deal-data.ts';
import type { DealFilters } from '../src/http/pages/deal-data.ts';
import { timelineCard } from '../src/http/pages/timeline.ts';
import { todayPage } from '../src/http/pages/today.ts';
import { pipelineSections } from '../src/reports/pipeline.ts';
import { pipelineId, stageId } from './deal-helpers.ts';
import { BANKER, MANAGER, OTHER_BANKER, freshDatabase } from './helpers.ts';
import { buildTeams } from './sight-harness.ts';
import type { TeamsFixture } from './sight-harness.ts';
import { addCompany, addDeal } from './loan-fixtures.ts';

function pragma(db: DatabaseSync, name: string): number {
  const row = db.prepare(`PRAGMA ${name}`).get() as Record<string, number>;
  return Object.values(row)[0]!;
}

test('a file database opens with the speed pragmas', () => {
  const db = openDatabase(join(mkdtempSync(join(tmpdir(), 'crm-pragma-')), 'crm.db'));
  assert.equal(pragma(db, 'synchronous'), 1);
  assert.equal(pragma(db, 'cache_size'), -65536);
  assert.equal(pragma(db, 'temp_store'), 2);
  assert.equal(pragma(db, 'journal_size_limit'), 64 * 1024 * 1024);
  assert.equal(pragma(db, 'foreign_keys'), 1);
  db.close();
});

function planOf(db: DatabaseSync, sql: string, params: string[] = []): string {
  const rows = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as { detail: string }[];
  return rows.map((row) => row.detail).join('\n');
}

test('migration 0012 indexes serve the queries they were added for', () => {
  const db = freshDatabase();
  const cases: [string, string, string[]][] = [
    ['deals_primary_contact', 'SELECT id FROM deals WHERE primary_contact_id = ?', ['x']],
    [
      'companies_list_order',
      'SELECT id FROM companies ORDER BY legal_name COLLATE NOCASE, id LIMIT 50',
      [],
    ],
    [
      'contacts_list_order',
      'SELECT id FROM contacts ORDER BY display_name COLLATE NOCASE, id LIMIT 50',
      [],
    ],
    ['tasks_creator', "SELECT id FROM tasks WHERE status = 'open' AND created_by = ?", ['x']],
    [
      'tasks_completed',
      "SELECT id FROM tasks WHERE status = 'done' AND completed_at >= ? ORDER BY completed_at DESC",
      ['2026-01-01'],
    ],
    [
      'deals_creator',
      'SELECT created_by, count(*) FROM deals WHERE created_at >= ? AND created_at < ? GROUP BY created_by',
      ['2026-01-01', '2026-02-01'],
    ],
    ['receipts_created', "DELETE FROM receipts WHERE created_at < '2026-01-01'", []],
  ];
  for (const [index, sql, params] of cases) {
    assert.match(planOf(db, sql, params), new RegExp(index), index);
  }
});

test('a timeline reads activity_links by index and never scans activities', () => {
  const db = freshDatabase();
  const plan = planOf(
    db,
    `SELECT a.* FROM (
       SELECT activity_id FROM activity_links WHERE company_id = ?
       UNION SELECT activity_id FROM activity_links
         WHERE deal_id IN (SELECT id FROM deals WHERE company_id = ?)) s
     JOIN activities a ON a.id = s.activity_id`,
    ['x', 'x'],
  );
  assert.match(plan, /activity_links_company/);
  assert.match(plan, /activity_links_deal/);
  assert.doesNotMatch(plan, /SCAN (a|activities)\b/);
});

test('the changes card resolves every name in one query per field', () => {
  const db = freshDatabase();
  const companyId = addCompany(db, 'Acme', BANKER.id);
  const insert = db.prepare(
    `INSERT INTO audit_log (at, actor_id, actor_role, command, record_type, record_id, before_json, after_json)
     VALUES (?, 'test-manager', 'manager', 'company.update', 'company', ?, ?, ?)`,
  );
  const owners = [BANKER.id, OTHER_BANKER.id, MANAGER.id];
  for (let index = 0; index < 12; index++) {
    const before = JSON.stringify({ id: companyId, owner_id: owners[index % 3] });
    const after = JSON.stringify({ id: companyId, owner_id: owners[(index + 1) % 3] });
    insert.run(`2026-12-0${(index % 9) + 1}T10:00:00.000Z`, companyId, before, after);
  }
  let userLookups = 0;
  const prepare = db.prepare.bind(db);
  db.prepare = ((sql: string) => {
    if (/FROM users WHERE id IN/.test(sql)) {
      userLookups++;
    } else if (/FROM users WHERE id = \?/.test(sql)) {
      userLookups += 100;
    }
    return prepare(sql);
  }) as typeof db.prepare;
  const text = changesCard(db, { type: 'company', id: companyId, path: '/x' }, false).toString();
  assert.equal(userLookups, 1);
  assert.match(text, /Owner: Test Banker → Other Banker/);
});

function reportContext(db: DatabaseSync, from: string, to: string): ReportContext {
  return {
    db,
    actor: MANAGER,
    today: to,
    params: new URLSearchParams(),
    filters: { from, to } as ReportContext['filters'],
  };
}

test('the activity report counts a day through its last second and not the next', () => {
  const db = freshDatabase();
  const insert = db.prepare(
    `INSERT INTO activities (id, kind, occurred_at, subject, created_by, created_at, updated_at)
     VALUES (?, ?, ?, 's', ?, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`,
  );
  insert.run(randomUUID(), 'call', '2026-03-31T23:59:59.999Z', BANKER.id);
  insert.run(randomUUID(), 'call', '2026-03-01T00:00:00.000Z', BANKER.id);
  insert.run(randomUUID(), 'call', '2026-04-01T00:00:00.000Z', BANKER.id);
  insert.run(randomUUID(), 'call', '2026-02-28T23:59:59.999Z', BANKER.id);
  insert.run(randomUUID(), 'note', '2026-03-15T08:00:00.000Z', OTHER_BANKER.id);
  const [section] = activitySections(reportContext(db, '2026-03-01', '2026-03-31'));
  const byName = new Map(section!.rows.map((row) => [row[0], row]));
  assert.deepEqual(byName.get('Test Banker')![1], {
    text: '2',
    href: '/activities?kind=call&owner=test-banker&from=2026-03-01&to=2026-03-31',
  });
  assert.equal((byName.get('Other Banker')![4] as { text: string }).text, '1');
  assert.equal(byName.get('Test Manager')![1], 0);
});

test('deals won this month use a half-open month range', () => {
  const db = freshDatabase();
  const company = addCompany(db, 'Acme');
  const dealIds = [
    addDeal(db, company, true),
    addDeal(db, company, true),
    addDeal(db, company, true),
  ];
  const setClosed = db.prepare('UPDATE deals SET closed_on = ?, owner_id = ? WHERE id = ?');
  setClosed.run('2026-12-01', BANKER.id, dealIds[0]!);
  setClosed.run('2026-12-31', BANKER.id, dealIds[1]!);
  setClosed.run('2027-01-01', BANKER.id, dealIds[2]!);
  assert.equal(wonThisMonth(db, sightOf(db, BANKER), BANKER.id, '2026-12-09').count, 2);
  assert.equal(wonThisMonth(db, sightOf(db, BANKER), BANKER.id, '2027-01-15').count, 1);
});

test('shared filters: literal LIKE patterns and the owner clause', () => {
  assert.equal(likePattern('50%_off\\'), '%50\\%\\_off\\\\%');
  assert.equal(ownerFilter('d.owner_id', '', 'me'), null);
  assert.deepEqual(ownerFilter('d.owner_id', 'mine', 'me'), {
    sql: 'd.owner_id = ?',
    params: ['me'],
  });
  assert.deepEqual(ownerFilter('d.owner_id', 'u9', 'me'), {
    sql: 'd.owner_id = ?',
    params: ['u9'],
  });
  assert.deepEqual(ownerFilter('d.owner_id', 'unassigned', 'me'), {
    sql: 'd.owner_id IS NULL',
    params: [],
  });
  assert.deepEqual(ownerFilter('t.owner_id', 'none', 'me'), {
    sql: 't.owner_id IS NULL',
    params: [],
  });
});

const BULK = 2000;
const PAGE_BUDGET_MS = 1500;

/** North, South and walled East, each with `BULK` open deals and as many notes on one shared company. */
function bulkTeams(): TeamsFixture {
  const fixture = buildTeams();
  const { db, actors, companyId } = fixture;
  const pipeline = pipelineId(db);
  const stage = stageId(db, pipeline, 'lead');
  const owners = [actors.northBanker, actors.southBanker, actors.eastBanker];
  const deal = db.prepare(
    `INSERT INTO deals (id, name, company_id, pipeline_id, stage_id, product, probability_bps,
       stage_entered_at, owner_id, origin, created_by, created_at, updated_at, amount_cents)
     VALUES (?, ?, ?, ?, ?, 'term_loan', 1000, ?, ?, 'manual', ?, ?, ?, 250000)`,
  );
  const note = db.prepare(
    `INSERT INTO activities (id, kind, occurred_at, subject, created_by, created_at, updated_at)
     VALUES (?, 'note', ?, ?, ?, ?, ?)`,
  );
  const link = db.prepare(
    `INSERT INTO activity_links (id, activity_id, company_id, link_source, created_by, created_at)
     VALUES (?, ?, ?, 'manual', ?, ?)`,
  );
  const at = '2026-12-01T10:00:00.000Z';
  db.exec('BEGIN');
  for (const owner of owners) {
    for (let index = 0; index < BULK; index++) {
      const activity = randomUUID();
      const name = `${owner.id} deal ${index}`;
      deal.run(randomUUID(), name, companyId, pipeline, stage, at, owner.id, owner.id, at, at);
      note.run(activity, at, `${owner.id} note ${index}`, owner.id, at, at);
      link.run(randomUUID(), activity, companyId, owner.id, at);
    }
  }
  db.exec('COMMIT');
  return fixture;
}

function milliseconds(action: () => unknown): number {
  action();
  const start = performance.now();
  action();
  return performance.now() - start;
}

test('a segregated viewer and viewers of open teams read the big pages within budget', () => {
  const fixture = bulkTeams();
  const { db, actors, companyId } = fixture;
  const today = '2026-12-10';
  for (const viewer of [actors.eastManager, actors.northManager, actors.southBanker]) {
    const sight = sightOf(db, viewer);
    const filters = { status: 'open', owner: '', text: '' } as DealFilters;
    const pages: Record<string, () => unknown> = {
      'deals list': () => listDeals(db, filters, viewer.id, sight),
      'company timeline': () => timelineCard(db, { companyId }, { actor: viewer }).toString(),
      today: () => todayPage(db, viewer, today).toString(),
      'pipeline report': () =>
        pipelineSections({ ...reportContext(db, '2026-01-01', today), actor: viewer }),
    };
    for (const [name, action] of Object.entries(pages)) {
      const elapsed = milliseconds(action);
      assert.ok(elapsed < PAGE_BUDGET_MS, `${name} for ${viewer.id}: ${Math.round(elapsed)} ms`);
    }
  }
});

test('the unit predicate finds deals by team through an index', () => {
  const { db, units } = buildTeams();
  const plan = planOf(
    db,
    `SELECT d.id FROM deals d WHERE d.status = 'open' AND d.unit_id IN ('${units.north}', '${units.south}')`,
  );
  assert.match(plan, /INDEX/);
  assert.doesNotMatch(plan, /SCAN d\b|SCAN deals/);
});
