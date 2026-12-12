import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import { runCommand } from '../src/commands/index.ts';
import { configuredDateOf, configuredToday } from '../src/dates.ts';
import { addDays } from '../src/domain/key-dates.ts';
import { depositsOf, maturitiesOf } from '../src/http/pages/prep-facts.ts';
import { sightOf } from '../src/auth/sight.ts';
import { actorOf, companyId } from './enrichment-harness.ts';
import { LOAN_HEADER, LOAN_VIEW, scalar, setup, sync } from './tableau-harness.ts';
import type { Demo } from './tableau-harness.ts';
import { startApp } from './tableau-http.ts';

const MERIDIAN = 'Meridian Point Logistics';

function connect(demo: Demo, who: string, mailbox: string): string {
  const id = randomUUID();
  const user = actorOf(demo, who).id;
  const now = new Date().toISOString();
  demo.db
    .prepare(
      `INSERT INTO mail_connections (id, user_id, mailbox, entra_oid, status, connected_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'active', ?, ?, ?)`,
    )
    .run(id, user, mailbox, `oid-${who}`, now, now, now);
  return id;
}

function putOnCalendar(demo: Demo, connectionId: string, activityId: string): void {
  const now = new Date().toISOString();
  demo.db
    .prepare(
      `INSERT INTO calendar_events (id, connection_id, ical_uid, graph_event_id, activity_id, start_at, end_at, last_modified, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(randomUUID(), connectionId, randomUUID(), 'graph', activityId, now, now, now, now, now);
}

function logMeeting(demo: Demo, company: string): string {
  const contact = scalar(
    demo.db,
    'SELECT contact_id FROM company_contacts WHERE company_id = ? ORDER BY rowid LIMIT 1',
    company,
  );
  const result = runCommand(demo.db, actorOf(demo, 'marcus'), {
    command: 'activity.log',
    idempotencyKey: randomUUID(),
    input: {
      kind: 'meeting',
      occurredAt: `${addDays(configuredToday(), 2)}T15:00`,
      subject: 'Calendar privacy meeting',
      companyId: company,
      contactId: contact,
    },
  }) as { id: string };
  return result.id;
}

async function sheetOf(app: Awaited<ReturnType<typeof startApp>>, who: string, path: string) {
  const response = await app.get(await app.signIn(who), path);
  assert.equal(response.status, 200);
  return response.text();
}

test("loop in the RM asks only about the official RM's own calendar: another banker's calendar is not read", async () => {
  const demo = setup();
  const app = await startApp(demo);
  try {
    const company = companyId(demo, MERIDIAN);
    const meeting = logMeeting(demo, company);
    const tom = connect(demo, 'tom', 'tom.private@cu.example');
    putOnCalendar(demo, tom, meeting);
    const path = `/companies/${company}/prep?meeting=${meeting}`;
    const page = await sheetOf(app, 'priya', path);
    assert.doesNotMatch(
      page,
      /Tom Reyes/,
      "Tom's calendar holds the meeting; his name is not read",
    );
    assert.match(page, /Loop in the RM/, 'the RM is not on it');
    const priya = connect(demo, 'priya', 'priya.private@cu.example');
    putOnCalendar(demo, priya, meeting);
    const withRm = await sheetOf(app, 'priya', path);
    assert.doesNotMatch(withRm, /Loop in the RM/);
    assert.match(withRm, /From our side[\s\S]*Priya Nair/);
    for (const mailbox of ['tom.private', 'priya.private']) {
      assert.ok(!withRm.includes(mailbox), 'no mailbox appears on the sheet');
      assert.ok(!page.includes(mailbox), 'no mailbox appears on the sheet');
    }
    const tomsPage = await sheetOf(app, 'tom', path);
    assert.ok(!tomsPage.includes('priya.private'), "Priya's connection is not shown to Tom");
    assert.ok(!tomsPage.includes(priya), "Priya's connection id is not shown to Tom");
  } finally {
    app.close();
  }
});

function lastSeen(db: DatabaseSync, stamp: string): void {
  db.prepare('UPDATE tableau_rows SET last_seen_at = ?').run(stamp);
}

test('deposits and maturities follow the columns shown on the company, and dates are the configured calendar date', async () => {
  const demo = setup();
  await sync(demo, demo.bookId);
  const company = companyId(demo, MERIDIAN);
  const sight = sightOf(demo.db, actorOf(demo, 'priya'));
  const stamp = '2026-03-10T02:00:00.000Z';
  lastSeen(demo.db, stamp);
  const shown = depositsOf(demo.db, sight, company);
  assert.ok(shown, 'deposits are shown while the column is');
  assert.match(
    shown.source,
    new RegExp(`Mar ${Number(configuredDateOf(stamp).slice(8))}, 2026`),
    'the source date is the local date, not the UTC date',
  );
  demo.db.prepare('UPDATE tableau_columns SET show_company = 0').run();
  assert.equal(depositsOf(demo.db, sight, company), null, 'a hidden column adds nothing');
});

test('a Tableau maturity is ignored when the CRM holds that loan number as a closed loan', async () => {
  const demo = setup();
  const company = String(
    scalar(demo.db, "SELECT borrower_company_id FROM loans WHERE loan_number = 'SA-2001'"),
  );
  const matures = addDays(configuredToday(), 40);
  await sync(demo, demo.bookId);
  await sync(demo, demo.loanId, {
    [LOAN_VIEW]: [LOAN_HEADER, `SA-2001,x,Tom Reyes,"$987,654.00",9,${matures}`].join('\n'),
  });
  const sight = sightOf(demo.db, actorOf(demo, 'renee'));
  const lines = () => maturitiesOf(demo.db, sight, company).loans.map((line) => line.label);
  assert.ok(lines().includes('Loan SA-2001'), 'it matures while open');
  demo.db
    .prepare(
      "UPDATE loans SET status = 'paid_off', closed_on = '2026-01-05' WHERE loan_number = 'SA-2001'",
    )
    .run();
  assert.ok(!lines().includes('Loan SA-2001'), 'a closed loan has no maturity to warn about');
});
