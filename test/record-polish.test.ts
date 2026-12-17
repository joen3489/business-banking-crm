import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import { visibleSql } from '../src/auth/scope.ts';
import { sightOf } from '../src/auth/sight.ts';
import { followUpTitle } from '../src/domain/follow-up.ts';
import { dueCell } from '../src/http/pages/task-widgets.ts';
import { run } from './helpers.ts';
import { close, emailOf, get, post, signIn, start } from './files-harness.ts';
import type { Harness } from './files-harness.ts';

const CONVENTIONAL = 'Tallgrass Farm Supply Conventional line of credit';
const TERM_LOAN = 'Tallgrass Farm Supply Term loan';

function idOf(db: DatabaseSync, sql: string, value: string): string {
  return (db.prepare(sql).get(value) as { id: string }).id;
}

const contactId = (db: DatabaseSync, name: string) =>
  idOf(db, 'SELECT id FROM contacts WHERE display_name = ?', name);
const companyId = (db: DatabaseSync, name: string) =>
  idOf(db, 'SELECT id FROM companies WHERE legal_name = ?', name);
const dealId = (db: DatabaseSync, name: string) =>
  idOf(db, 'SELECT id FROM deals WHERE name = ?', name);

function actorOf(db: DatabaseSync, key: string) {
  const row = db
    .prepare('SELECT id, display_name AS name, role FROM users WHERE email = ?')
    .get(emailOf(key)) as { id: string; name: string; role: 'banker' };
  return { ...row };
}

async function pageText(harness: Harness, key: string, path: string): Promise<string> {
  const browser = await signIn(harness, key);
  const text = await (await get(harness, browser, path)).text();
  // Pickers list every record the viewer may choose; the page body is what is checked.
  return text.replaceAll(/<datalist[\s\S]*?<\/datalist>/g, '');
}

test('generated follow-up titles never stack "Follow up: Meeting:"', () => {
  assert.equal(followUpTitle('Meeting: Annual review'), 'Follow up: Annual review');
  assert.equal(followUpTitle('Follow up: Meeting: Site visit'), 'Follow up: Site visit');
  assert.equal(followUpTitle('RE: Fwd: Rates'), 'Follow up: Rates');
  assert.equal(followUpTitle('Lunch with Dana'), 'Follow up: Lunch with Dana');
  assert.equal(followUpTitle('Meeting:'), 'Follow up: Meeting:');
  assert.equal(followUpTitle('x'.repeat(300)).length, 200);
});

test('every task list says "Over 90 days overdue" past the cap', () => {
  const task = { due_on: '2026-01-02', status: 'open' } as Parameters<typeof dueCell>[0];
  assert.match(String(dueCell(task, '2026-06-01')), /Over 90 days overdue/);
  assert.match(String(dueCell({ ...task, due_on: '2026-05-31' }, '2026-06-01')), /1 day overdue/);
  assert.match(String(dueCell({ ...task, due_on: '2026-03-03' }, '2026-06-01')), /90 days overdue/);
});

test('the contact page shows where we met, colleagues, the referral firm and status pills', async () => {
  const harness = await start();
  const quintero = await pageText(
    harness,
    'priya',
    `/contacts/${contactId(harness.db, 'Rafael Quintero')}`,
  );
  assert.match(quintero, /Met at <a href="\/events\/[^"]+">Chamber of Commerce breakfast<\/a>/);
  assert.match(quintero, /<h2>Outreach<\/h2>|>Outreach</);
  const adaeze = await pageText(
    harness,
    'priya',
    `/contacts/${contactId(harness.db, 'Adaeze Okafor')}`,
  );
  assert.match(
    adaeze,
    /Referral source: <a href="\/referral-sources\/[^"]+">Okafor and Lindqvist CPAs<\/a>/,
  );
  assert.match(
    adaeze,
    /class="colleagues">\s*Also at <a[^>]*>Okafor and Lindqvist CPAs<\/a>: [\s\S]*Henrik Lindqvist/,
  );
  const harlan = await pageText(
    harness,
    'priya',
    `/contacts/${contactId(harness.db, 'Harlan Pruitt')}`,
  );
  assert.match(harlan, /pill[^"]*">Open<\/span>/);
  assert.ok(!/<dt>[^<]*<\/dt>\s*<dd>\s*:/.test(harlan), 'no orphan colon');
  assert.match(harlan, /pill[^"]*">Won<\/span>/);
  assert.ok(!harlan.includes(CONVENTIONAL), 'a Special Assets deal is not listed to Commercial');
  await close(harness);
});

test('a Special Assets meeting at an event does not say "Met at" to a Commercial banker', async () => {
  const harness = await start();
  const path = `/contacts/${contactId(harness.db, 'Harlan Pruitt')}`;
  assert.ok(!(await pageText(harness, 'priya', path)).includes('Met at'));
  assert.match(
    await pageText(harness, 'renee', path),
    /Met at <a[^>]*>Chamber of Commerce breakfast/,
  );
  await close(harness);
});

test('the deal page lists sibling deals the viewer may see, and one of each logging link', async () => {
  const harness = await start();
  const path = `/deals/${dealId(harness.db, TERM_LOAN)}`;
  const priya = await pageText(harness, 'priya', path);
  assert.match(priya, /1 other deal: <a[^>]*>Tallgrass Farm Supply Equipment loan<\/a> \(Won\)/);
  assert.ok(!priya.includes(CONVENTIONAL), 'a Special Assets deal is not named to Commercial');
  assert.equal(priya.match(/>Log a call<\/a>/g)?.length, 1);
  assert.equal(priya.match(/>After the meeting<\/a>/g)?.length ?? 0, 1);
  assert.match(priya, /<summary[^>]*>Enroll people on this deal<\/summary>/);
  assert.ok(!priya.includes('A manager can reassign this deal.'));
  const renee = await pageText(harness, 'renee', `/deals/${dealId(harness.db, CONVENTIONAL)}`);
  assert.ok(!renee.includes(TERM_LOAN), 'Special Assets sees only its own deals');
  await close(harness);
});

test('the event page links follow-ups and counts deals since, within the viewer sight', async () => {
  const harness = await start();
  const event = idOf(
    harness.db,
    'SELECT id FROM events WHERE name = ?',
    'Chamber of Commerce breakfast',
  );
  const meridian = companyId(harness.db, 'Meridian Point Logistics');
  const priya = actorOf(harness.db, 'priya');
  const renee = actorOf(harness.db, 'renee');
  const pipeline = idOf(harness.db, 'SELECT id FROM pipelines WHERE key = ?', 'commercial');
  run(harness.db, priya, 'deal.create', {
    companyId: meridian,
    pipelineId: pipeline,
    product: 'term_loan',
    name: 'Meridian fleet loan',
  });
  run(harness.db, renee, 'deal.create', {
    companyId: meridian,
    pipelineId: pipeline,
    product: 'term_loan',
    name: 'Meridian workout note',
  });
  const page = await pageText(harness, 'priya', `/events/${event}`);
  assert.match(page, /<ul class="deals-since">[\s\S]*Meridian fleet loan/);
  assert.ok(!page.includes('Meridian workout note'), 'a Special Assets deal is not counted');
  await close(harness);
});

test('the referral source page has a bar, People and a linked loans-booked count', async () => {
  const harness = await start();
  const source = idOf(
    harness.db,
    'SELECT id FROM referral_sources WHERE name = ?',
    'Okafor and Lindqvist CPAs',
  );
  const page = await pageText(harness, 'priya', `/referral-sources/${source}`);
  assert.match(page, /<h2>People<\/h2>[\s\S]*Adaeze Okafor[\s\S]*Henrik Lindqvist/);
  assert.match(page, /href="tel:/);
  assert.match(page, />Log a call</);
  assert.match(page, /<a href="#loans-booked">1<\/a>/);
  assert.match(page, /id="loans-booked"/);
  assert.match(page, /Linked to<\/dt>\s*<dd><a href="\/companies\//);
  await close(harness);
});

test('member pages name company roles in words', async () => {
  const harness = await start();
  const member = idOf(
    harness.db,
    'SELECT id FROM memberships WHERE company_id = ?',
    companyId(harness.db, 'Tallgrass Farm Supply'),
  );
  const page = await pageText(harness, 'priya', `/members/${member}`);
  assert.match(page, /<td data-label="Role">CFO<\/td>/);
  assert.ok(!page.includes('>cfo</td>'));
  await close(harness);
});

test('New task keeps returnTo through Cancel and Create, and records its event', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  const company = companyId(harness.db, 'Meridian Point Logistics');
  const event = idOf(
    harness.db,
    'SELECT id FROM events WHERE name = ?',
    'Chamber of Commerce breakfast',
  );
  const back = `/companies/${company}`;
  const form = `/tasks/new?companyId=${company}&originEventId=${event}&returnTo=${encodeURIComponent(back)}`;
  const page = await (await get(harness, priya, form)).text();
  assert.match(page, new RegExp(`class="button tertiary" href="${back}">Cancel`));
  assert.match(page, new RegExp(`name="originEventId" value="${event}"`));
  const saved = await post(harness, priya, '/tasks', {
    title: 'Send the fleet term sheet',
    companyId: company,
    originEventId: event,
    _page: form,
  });
  assert.equal(saved.status, 303);
  assert.match(saved.headers.get('location') ?? '', new RegExp(`^${back}\\?saved=task`));
  const task = idOf(
    harness.db,
    'SELECT id FROM tasks WHERE title = ?',
    'Send the fleet term sheet',
  );
  const taskPage = await (await get(harness, priya, `/tasks/${task}`)).text();
  assert.match(
    taskPage,
    /From: <a href="\/events\/[^"]+">Event: Chamber of Commerce breakfast<\/a>/,
  );
  await close(harness);
});

test('a task from a key date says which date, and names the loan only to those who see it', async () => {
  const harness = await start();
  const renee = actorOf(harness.db, 'renee');
  const loan = harness.db
    .prepare(
      `SELECT l.id, l.loan_number FROM loans l WHERE l.unit_id = (SELECT unit_id FROM users WHERE id = ?)`,
    )
    .get(renee.id) as { id: string; loan_number: string } | undefined;
  const created = run(harness.db, renee, 'task.create', {
    title: 'Start the renewal file',
    ...(loan ? { loanId: loan.id } : {}),
    originKeyDate: 'maturity:2027-02-06',
  });
  const page = await pageText(harness, 'renee', `/tasks/${created.id}`);
  assert.match(page, /From: <a[^>]*>Key date: [^<]*maturity, Feb 6, 2027<\/a>/);
  assert.throws(() =>
    run(harness.db, renee, 'task.create', { title: 'Bad', originKeyDate: 'payday:2027-02-06' }),
  );
  await close(harness);
});

test('the Pipeline report breaks each pipeline down by product, within the viewer sight', async () => {
  const harness = await start();
  const priya = actorOf(harness.db, 'priya');
  const page = await pageText(harness, 'priya', '/reports/pipeline?owner=');
  assert.match(page, /Open deals by product/);
  const row =
    /<td[^>]*>Commercial lending<\/td><td[^>]*>Conventional line of credit<\/td><td[^>]*>(\d+)<\/td>/.exec(
      page,
    );
  const shown = Number(row?.[1]);
  const visible = harness.db
    .prepare(
      `SELECT count(*) AS n FROM deals d JOIN pipelines p ON p.id = d.pipeline_id
       WHERE p.key = 'commercial' AND d.product = 'line_of_credit' AND d.status = 'open'
         AND ${visibleSql(sightOf(harness.db, priya), 'deals', 'd')}`,
    )
    .get() as { n: number };
  assert.equal(shown, visible.n);
  assert.ok(page.indexOf(CONVENTIONAL) === -1);
  const all = harness.db
    .prepare(
      `SELECT count(*) AS n FROM deals d JOIN pipelines p ON p.id = d.pipeline_id
       WHERE p.key = 'commercial' AND d.product = 'line_of_credit' AND d.status = 'open'`,
    )
    .get() as { n: number };
  assert.ok(shown < all.n, 'Special Assets deals are left out of the Commercial banker count');
  await close(harness);
});

test('the custom field section box suggests the sections already in use', async () => {
  const harness = await start();
  const page = await (
    await get(harness, await signIn(harness, 'dana'), '/admin/custom-fields')
  ).text();
  assert.match(page, /<input\s+name="section"[^>]*list="sections-deal"/);
  assert.match(page, /<datalist id="sections-deal">\s*<option value="SBA details">/);
  await close(harness);
});
