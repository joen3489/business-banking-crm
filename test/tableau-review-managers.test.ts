import assert from 'node:assert/strict';
import { test } from 'node:test';
import { statusOf } from './helpers.ts';
import {
  BOOK_HEADER,
  BOOK_VIEW,
  LOAN_HEADER,
  LOAN_VIEW,
  command,
  companyOfMember,
  ownerEmailOf,
  runRow,
  scalar,
  setup,
  sync,
  updateFeed,
  userId,
} from './tableau-harness.ts';
import type { Demo } from './tableau-harness.ts';
import { startApp } from './tableau-http.ts';

const PRIYA = 'priya.nair@cu-demo.test';
const TOM = 'tom.reyes@cu-demo.test';
const SET_IN_TABLEAU = 'Set in Tableau. Change it there; the CRM follows on the next sync.';

/** The loan report as a manager source: its rows DL-1002 and SA-2001 are two loans of one company. */
function loanFeedAsManagerSource(demo: Demo): string {
  updateFeed(demo, demo.loanId, { role: 'rm_source', rmColumn: 'RM Name' });
  command(demo, 'tableauRm.map', { value: 'Priya Nair', userId: userId(demo.db, PRIYA) });
  command(demo, 'tableauRm.map', { value: 'Tom Reyes', userId: userId(demo.db, TOM) });
  const loan = demo.db
    .prepare("SELECT borrower_company_id AS company FROM loans WHERE loan_number = 'DL-1002'")
    .get() as { company: string };
  return loan.company;
}

const twoLoans = (first: string, second: string) =>
  [
    LOAN_HEADER,
    `DL-1002,x,${first},"$1.00",2,2027-01-01`,
    `SA-2001,x,${second},"$2.00",5,2027-01-01`,
  ].join('\n');

function ownerAudits(demo: Demo): number {
  const sql =
    "SELECT count(*) FROM audit_log WHERE command = 'tableau.applyRows' AND record_type = 'company'";
  return Number(scalar(demo.db, sql));
}

test('two rows of one company that name different managers change nothing and count an error, every sync', async () => {
  const demo = setup();
  const company = loanFeedAsManagerSource(demo);
  const owner = ownerEmailOf(demo.db, company);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const result = await sync(demo, demo.loanId, {
      [LOAN_VIEW]: twoLoans('Priya Nair', 'Tom Reyes'),
    });
    assert.equal(result.status, 'ok');
    const run = runRow(demo.db, result.runId);
    assert.equal(run.errors, 1);
    assert.equal(run.rm_changed, 0);
    assert.match(String(run.message), /different managers/);
    assert.equal(ownerEmailOf(demo.db, company), owner);
  }
  assert.equal(ownerAudits(demo), 0);
});

test('two rows of one company that agree set the manager once', async () => {
  const demo = setup();
  const company = loanFeedAsManagerSource(demo);
  const csv = twoLoans('Tom Reyes', 'Tom Reyes');
  await sync(demo, demo.loanId, { [LOAN_VIEW]: csv });
  assert.equal(ownerEmailOf(demo.db, company), TOM);
  const audits = ownerAudits(demo);
  const second = await sync(demo, demo.loanId, { [LOAN_VIEW]: csv });
  assert.equal(runRow(demo.db, second.runId).rm_changed, 0);
  assert.equal(ownerAudits(demo), audits);
  assert.ok(audits <= 1);
});

test('on a manager feed a key that appears twice refuses both rows', async () => {
  const demo = setup();
  const company = companyOfMember(demo.db, 'M-1002');
  const owner = ownerEmailOf(demo.db, company);
  const tail = 'Gold,1,1,3,2026-11-01,Main';
  const csv = [
    BOOK_HEADER,
    `M-1002,${PRIYA},${tail}`,
    `M-1002,${TOM},${tail}`,
    `M-1005,${TOM},${tail}`,
  ];
  const result = await sync(demo, demo.bookId, { [BOOK_VIEW]: csv.join('\n') });
  assert.equal(result.status, 'ok');
  const keys = demo.db
    .prepare('SELECT key_text FROM tableau_rows WHERE feed_id = ?')
    .all(demo.bookId);
  assert.deepEqual(
    keys.map((row) => row.key_text),
    ['M-1005'],
  );
  assert.equal(runRow(demo.db, result.runId).errors, 2);
  assert.equal(ownerEmailOf(demo.db, company), owner);
});

function handoverTomToPriya(demo: Demo) {
  return command(demo, 'user.handover', {
    fromId: userId(demo.db, TOM),
    toId: userId(demo.db, PRIYA),
    include: ['companies'],
    deactivate: false,
  }) as { keptInTableau: number };
}

test('a handover leaves a company whose manager is set in Tableau with its manager and says so', async () => {
  const demo = setup();
  await sync(demo, demo.bookId);
  const company = companyOfMember(demo.db, 'M-1002');
  assert.equal(ownerEmailOf(demo.db, company), TOM);
  const app = await startApp(demo);
  try {
    const admin = await app.signIn('dana');
    const path = `/admin/users/${userId(demo.db, TOM)}/handover?to=${userId(demo.db, PRIYA)}`;
    const before = await (await app.get(admin, path)).text();
    assert.match(before, /\d+ compan(?:y|ies) kept: their manager is set in Tableau/);
  } finally {
    app.close();
  }
  const result = handoverTomToPriya(demo);
  assert.equal(ownerEmailOf(demo.db, company), TOM);
  assert.ok(result.keptInTableau >= 1);
});

test('the Tableau lock lapses when the source feed is paused or information only, or its manager is disabled', async () => {
  const setOwner = (demo: Demo, company: string) =>
    statusOf(() =>
      command(
        demo,
        'company.setOwner',
        { id: company, ownerId: userId(demo.db, PRIYA) },
        Number(scalar(demo.db, 'SELECT version FROM companies WHERE id = ?', company)),
      ),
    );
  for (const lapse of ['paused', 'information only', 'manager disabled']) {
    const demo = setup();
    await sync(demo, demo.bookId);
    const company = companyOfMember(demo.db, 'M-1002');
    assert.equal(setOwner(demo, company), 409, lapse);
    if (lapse === 'paused') {
      updateFeed(demo, demo.bookId, { active: false });
    } else if (lapse === 'information only') {
      updateFeed(demo, demo.bookId, { role: 'info', isPrimary: false });
    } else {
      demo.db.prepare("UPDATE users SET status = 'disabled' WHERE email = ?").run(TOM);
    }
    assert.equal(setOwner(demo, company), 0, lapse);
    assert.equal(ownerEmailOf(demo.db, company), PRIYA, lapse);
  }
});

test('the company page and handover treat a lapsed lock as an ordinary manager', async () => {
  const demo = setup();
  await sync(demo, demo.bookId);
  const company = companyOfMember(demo.db, 'M-1002');
  const app = await startApp(demo);
  try {
    const admin = await app.signIn('dana');
    assert.match(
      await (await app.get(admin, `/companies/${company}`)).text(),
      new RegExp(SET_IN_TABLEAU),
    );
    updateFeed(demo, demo.bookId, { role: 'info', isPrimary: false });
    const page = await (await app.get(admin, `/companies/${company}`)).text();
    assert.doesNotMatch(page, new RegExp(SET_IN_TABLEAU));
  } finally {
    app.close();
  }
  assert.equal(handoverTomToPriya(demo).keptInTableau, 0);
  assert.equal(ownerEmailOf(demo.db, company), PRIYA);
});
