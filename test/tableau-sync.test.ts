import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../src/auth/actor.ts';
import { commandRegistry, isInternalCommand, runCommand } from '../src/commands/index.ts';
import { openDatabase } from '../src/db/connection.ts';
import { loadFingerprintSecret, useFingerprintSecret } from '../src/domain/fingerprint.ts';
import { migrate } from '../src/db/migrate.ts';
import { DEMO_TABLEAU_CONFIG, demoTableau } from '../src/demo/tableau.ts';
import { seedDemo } from '../src/demo/seed.ts';
import { createTableauClient } from '../src/tableau/client.ts';
import { listFeeds } from '../src/tableau/feeds.ts';
import { isDue } from '../src/tableau/runner.ts';
import { syncFeed } from '../src/tableau/sync.ts';
import { statusOf } from './helpers.ts';

const SET_IN_TABLEAU = 'Set in Tableau. Change it there; the CRM follows on the next sync.';

type Demo = { db: DatabaseSync; admin: Actor; bookId: string; loanId: string };

function setup(): Demo {
  useFingerprintSecret(loadFingerprintSecret({}, false));
  const db = openDatabase(':memory:');
  migrate(db);
  seedDemo(db);
  const row = db.prepare("SELECT id, display_name FROM users WHERE role = 'admin'").get() as {
    id: string;
    display_name: string;
  };
  const feeds = listFeeds(db);
  const bookId = feeds.find((feed) => feed.name === 'Commercial book of business')?.id ?? '';
  const loanId = feeds.find((feed) => feed.name === 'Loan portfolio')?.id ?? '';
  return { db, admin: { id: row.id, name: row.display_name, role: 'admin' }, bookId, loanId };
}

/** A fetch that serves the demo reports, except that `override` replaces one view's CSV. */
function fetchWith(override: Record<string, string>): typeof fetch {
  return async (input, init) => {
    const url = new URL(String(input));
    const match = /\/views\/([^/]+)\/data$/.exec(url.pathname);
    const csv = match ? override[match[1] ?? ''] : undefined;
    return csv === undefined ? demoTableau.fetch(input, init) : new Response(csv);
  };
}

function sync(demo: Demo, feedId: string, override: Record<string, string> = {}) {
  const client = createTableauClient(DEMO_TABLEAU_CONFIG, fetchWith(override));
  return syncFeed(demo.db, client, feedId, 'manual');
}

function scalar(db: DatabaseSync, sql: string, ...args: string[]): unknown {
  return Object.values((db.prepare(sql).get(...args) as Record<string, unknown>) ?? {})[0];
}

function ownerOf(db: DatabaseSync, memberNumber: string): string | null {
  return db
    .prepare(
      `SELECT u.email FROM memberships m JOIN companies c ON c.id = m.company_id
       LEFT JOIN users u ON u.id = c.owner_id WHERE m.member_number = ?`,
    )
    .get(memberNumber) as never as string | null;
}

function ownerEmail(db: DatabaseSync, memberNumber: string): string | undefined {
  const row = ownerOf(db, memberNumber) as unknown as { email: string | null } | undefined;
  return row?.email ?? undefined;
}

function companyOf(db: DatabaseSync, memberNumber: string): string {
  return String(
    scalar(db, 'SELECT company_id FROM memberships WHERE member_number = ?', memberNumber),
  );
}

function versionOfCompany(db: DatabaseSync, id: string): number {
  return Number(scalar(db, 'SELECT version FROM companies WHERE id = ?', id));
}

function dump(db: DatabaseSync): string {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as {
    name: string;
  }[];
  return tables
    .map(({ name }) => JSON.stringify(db.prepare(`SELECT * FROM "${name}"`).all()))
    .join('\n');
}

const BOOK_HEADER =
  'Member Number,RM Email,Relationship Tier,Total Deposits,Total Loans,Deposit Accounts,Last Review Date,Branch';

test('the first sync reads, matches and sets managers; the same report again changes nothing', async () => {
  const demo = setup();
  const first = await sync(demo, demo.bookId);
  assert.equal(first.status, 'ok');
  assert.equal(ownerEmail(demo.db, 'M-1002'), 'tom.reyes@cu-demo.test');
  const run = demo.db.prepare('SELECT * FROM tableau_runs WHERE id = ?').get(first.runId ?? '');
  assert.equal(run?.rows_read, 15);
  assert.equal(run?.unmatched, 1);
  const records = scalar(demo.db, 'SELECT count(*) FROM source_records');
  const second = await sync(demo, demo.bookId);
  assert.equal(second.status, 'ok');
  const again = demo.db.prepare('SELECT * FROM tableau_runs WHERE id = ?').get(second.runId ?? '');
  assert.equal(again?.changed, 0);
  assert.equal(again?.unchanged, 15);
  assert.equal(scalar(demo.db, 'SELECT count(*) FROM source_records'), records);
});

test('a changed value is kept with the one before it', async () => {
  const demo = setup();
  const csv = (deposits: string) =>
    `${BOOK_HEADER}\nM-1001,priya.nair@cu-demo.test,Gold,"${deposits}",1,3,2026-11-01,Main Street`;
  await sync(demo, demo.bookId, { 'view-commercial-book': csv('$100,000.00') });
  await sync(demo, demo.bookId, { 'view-commercial-book': csv('$125,000.00') });
  const fact = demo.db
    .prepare(
      `SELECT value_text, previous_text, previous_as_of, as_of FROM client_facts
       WHERE company_id = ? AND previous_text IS NOT NULL`,
    )
    .get(companyOf(demo.db, 'M-1001'));
  assert.equal(fact?.value_text, '$125,000.00');
  assert.equal(fact?.previous_text, '$100,000.00');
  assert.ok(fact?.previous_as_of);
});

test('an unmatched row waits for a link and then feeds its facts on the next sync', async () => {
  const demo = setup();
  await sync(demo, demo.bookId);
  const row = demo.db
    .prepare('SELECT id FROM tableau_rows WHERE feed_id = ? AND company_id IS NULL')
    .get(demo.bookId) as { id: string };
  const company = companyOf(demo.db, 'M-1001');
  runCommand(demo.db, demo.admin, {
    command: 'tableauRow.link',
    idempotencyKey: randomUUID(),
    input: { rowId: row.id, companyId: company },
  });
  await sync(demo, demo.bookId);
  const facts = scalar(
    demo.db,
    "SELECT count(*) FROM client_facts WHERE row_key = 'M-1015' AND company_id = ?",
    company,
  );
  assert.ok(Number(facts) > 0);
});

test('a manager with no CRM user is reported, then a mapping resolves it', async () => {
  const demo = setup();
  await sync(demo, demo.bookId);
  const before = demo.db.prepare('SELECT * FROM tableau_runs ORDER BY started_at DESC').get();
  assert.equal(before?.rm_unknown, 1);
  const priya = scalar(demo.db, "SELECT id FROM users WHERE email = 'priya.nair@cu-demo.test'");
  runCommand(demo.db, demo.admin, {
    command: 'tableauRm.map',
    idempotencyKey: randomUUID(),
    input: { value: 'j.alvarez@cu-demo.test', userId: priya },
  });
  await sync(demo, demo.bookId);
  assert.equal(ownerEmail(demo.db, 'M-1004'), 'priya.nair@cu-demo.test');
});

test('columns that are not kept, and raw sensitive numbers, are never stored', async () => {
  const demo = setup();
  await sync(demo, demo.bookId);
  await sync(demo, demo.loanId);
  const text = dump(demo.db);
  assert.ok(!text.includes('Balance History'));
  assert.ok(!text.includes('4410029900'));
  assert.ok(!text.includes('82-1040000'));
});

test('a tax ID feed keeps only a fingerprint and the last four, and a conflicting link is a row error', async () => {
  const demo = setup();
  runCommand(demo.db, demo.admin, {
    command: 'tableauFeed.create',
    idempotencyKey: randomUUID(),
    input: {
      viewName: 'Loans by tax ID',
      name: 'Loans by tax ID',
      viewId: 'view-loan-portfolio',
      workbookName: 'Credit portfolio',
      viewPath: 'Creditportfolio/Loanportfolio',
      keyColumn: 'Borrower Tax ID',
      keyKind: 'tax_id',
      linkColumn: 'Loan Number',
      linkKind: 'loan_number',
      rmColumn: null,
      role: 'info',
      filters: [],
      syncDaily: false,
      syncTime: '06:15',
      skipNonWorking: false,
      isPrimary: false,
      columns: [
        {
          source: 'Risk Rating',
          label: 'Risk',
          kind: 'number',
          showCompany: true,
          showReports: true,
        },
      ],
    },
  });
  const feed = listFeeds(demo.db).find((item) => item.name === 'Loans by tax ID');
  assert.ok(feed);
  const originalLog = console.log;
  const logged: string[] = [];
  console.log = (...args: unknown[]) => logged.push(args.join(' '));
  try {
    const result = await sync(demo, feed.id);
    assert.equal(result.status, 'ok');
  } finally {
    console.log = originalLog;
  }
  assert.ok(!logged.join('\n').includes('82-1040000'));
  const text = dump(demo.db);
  assert.ok(!text.includes('82-1040000'));
  assert.ok(!text.includes('821040000'));
  const link = demo.db
    .prepare("SELECT key_value, last4 FROM tableau_key_links WHERE kind = 'tax_id' LIMIT 1")
    .get();
  assert.match(String(link?.key_value), /^[0-9a-f]{64}$/);
  assert.equal(String(link?.last4).length, 4);
  const conflict = `Borrower Tax ID,Loan Number,Risk Rating\n82-1040000,DL-1001,3\n82-1040000,DL-1002,3`;
  const bad = await sync(demo, feed.id, { 'view-loan-portfolio': conflict });
  assert.equal(bad.status, 'ok');
  const last = demo.db.prepare('SELECT * FROM tableau_runs ORDER BY started_at DESC').get();
  assert.ok(Number(last?.errors) >= 1);
});

test('Tableau wins on the manager; deal owners stay; a manual change is refused', async () => {
  const demo = setup();
  const company = companyOf(demo.db, 'M-1002');
  const dealOwners = JSON.stringify(
    demo.db.prepare('SELECT id, owner_id FROM deals ORDER BY id').all(),
  );
  await sync(demo, demo.bookId);
  assert.equal(
    JSON.stringify(demo.db.prepare('SELECT id, owner_id FROM deals ORDER BY id').all()),
    dealOwners,
  );
  const priya = String(
    scalar(demo.db, "SELECT id FROM users WHERE email = 'priya.nair@cu-demo.test'"),
  );
  let message = '';
  try {
    runCommand(demo.db, demo.admin, {
      command: 'company.setOwner',
      idempotencyKey: randomUUID(),
      input: { id: company, ownerId: priya },
      expectedVersion: versionOfCompany(demo.db, company),
    });
  } catch (error) {
    message = (error as Error).message;
  }
  assert.equal(message, SET_IN_TABLEAU);
  assert.equal(
    statusOf(() =>
      runCommand(demo.db, demo.admin, {
        command: 'company.setOwner',
        idempotencyKey: randomUUID(),
        input: { id: company, ownerId: priya },
        expectedVersion: versionOfCompany(demo.db, company),
      }),
    ),
    409,
  );
});

test('the admin opt-out lets the CRM manage the manager, and a sync leaves it alone', async () => {
  const demo = setup();
  await sync(demo, demo.bookId);
  const company = companyOf(demo.db, 'M-1002');
  runCommand(demo.db, demo.admin, {
    command: 'tableauCompany.manageRm',
    idempotencyKey: randomUUID(),
    input: { companyId: company, managedInCrm: true },
    expectedVersion: scalar(
      demo.db,
      'SELECT version FROM company_rm_source WHERE company_id = ?',
      company,
    ) as number,
  });
  const priya = String(
    scalar(demo.db, "SELECT id FROM users WHERE email = 'priya.nair@cu-demo.test'"),
  );
  runCommand(demo.db, demo.admin, {
    command: 'company.setOwner',
    idempotencyKey: randomUUID(),
    input: { id: company, ownerId: priya },
    expectedVersion: versionOfCompany(demo.db, company),
  });
  await sync(demo, demo.bookId);
  assert.equal(ownerEmail(demo.db, 'M-1002'), 'priya.nair@cu-demo.test');
});

test('an info feed never changes the manager', async () => {
  const demo = setup();
  const before = JSON.stringify(demo.db.prepare('SELECT id, owner_id FROM companies').all());
  await sync(demo, demo.loanId);
  assert.equal(JSON.stringify(demo.db.prepare('SELECT id, owner_id FROM companies').all()), before);
});

test('the Tableau commands are internal or admin-only', () => {
  const demo = setup();
  for (const name of ['tableau.startRun', 'tableau.applyRows', 'tableau.finishRun']) {
    assert.ok(isInternalCommand({ command: name }), name);
  }
  const banker: Actor = { id: 'x', name: 'X', role: 'banker' };
  for (const name of ['tableauFeed.create', 'tableauRow.link', 'tableauRm.map']) {
    assert.ok(commandRegistry[name], name);
    assert.equal(
      statusOf(() =>
        runCommand(demo.db, banker, { command: name, idempotencyKey: randomUUID(), input: {} }),
      ),
      403,
      name,
    );
  }
});

test('a feed that keeps a sensitive-looking column is refused', () => {
  const demo = setup();
  const status = statusOf(() =>
    runCommand(demo.db, demo.admin, {
      command: 'tableauFeed.create',
      idempotencyKey: randomUUID(),
      input: {
        viewName: 'Bad',
        name: 'Bad',
        viewId: 'view-commercial-book',
        workbookName: 'x',
        viewPath: 'x/y',
        keyColumn: 'Member Number',
        keyKind: 'member_number',
        linkColumn: null,
        linkKind: null,
        rmColumn: null,
        role: 'info',
        filters: [],
        syncDaily: false,
        syncTime: '06:15',
        skipNonWorking: false,
        isPrimary: false,
        columns: [
          {
            source: 'Deposit Account Number',
            label: 'Acct',
            kind: 'text',
            showCompany: true,
            showReports: true,
          },
        ],
      },
    }),
  );
  assert.equal(status, 400);
});

test('a daily feed is due after its time, once a day, and skips weekends when asked', () => {
  const demo = setup();
  const feed = listFeeds(demo.db)[0];
  assert.ok(feed);
  const daily = { ...feed, sync_daily: 1, sync_time: '06:15', skip_non_working: 1, active: 1 };
  const saturday = new Date('2026-12-12T20:00:00Z');
  const friday = new Date('2026-12-11T20:00:00Z');
  const early = new Date('2026-12-11T08:00:00Z');
  assert.equal(isDue(demo.db, daily, saturday), false);
  assert.equal(isDue(demo.db, daily, friday), true);
  assert.equal(isDue(demo.db, daily, early), false);
  assert.equal(isDue(demo.db, { ...daily, skip_non_working: 0 }, saturday), true);
});
