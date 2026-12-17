import assert from 'node:assert/strict';
import { test } from 'node:test';
import { configuredToday, addMonths } from '../src/dates.ts';
import { addDays, listKeyDates } from '../src/domain/key-dates.ts';
import { nextReviewAfter } from '../src/domain/relationship-review.ts';
import { sightOf } from '../src/auth/sight.ts';
import { close, get, post, signIn, start } from './files-harness.ts';
import type { Browser, Harness } from './files-harness.ts';
import { actorOf } from './after-meeting-harness.ts';
import { ADMIN, freshDatabase, run, statusOf } from './helpers.ts';
import { addCompany } from './deal-helpers.ts';

function companyNamed(harness: Harness, name: string): { id: string; next_review_on: string } {
  return harness.db
    .prepare('SELECT id, next_review_on FROM companies WHERE legal_name = ?')
    .get(name) as { id: string; next_review_on: string };
}

/** Undo puts the date back, deletes the note, cancels the task, and works once, for the saver only. */
async function assertUndo(
  harness: Harness,
  priya: Browser,
  receipt: string,
  brindle: { id: string; next_review_on: string },
): Promise<void> {
  const undone = await post(harness, priya, `/reviews/${receipt}/undo`, {
    returnTo: `/companies/${brindle.id}`,
  });
  assert.equal(undone.status, 303);
  assert.equal(
    companyNamed(harness, 'Brindle Creek Bakery').next_review_on,
    brindle.next_review_on,
  );
  const left = harness.db
    .prepare(
      "SELECT count(*) AS n FROM activities WHERE subject = 'Relationship review: Brindle Creek Bakery'",
    )
    .get() as { n: number };
  assert.equal(left.n, 0);
  const after = harness.db
    .prepare("SELECT status FROM tasks WHERE title = 'Collect the 2026 statements'")
    .get() as { status: string };
  assert.equal(after.status, 'cancelled');
  const again = () =>
    run(harness.db, actorOf(harness, 'priya'), 'company.reviewUndo', { id: receipt });
  assert.equal(statusOf(again), 409);
  const tom = () => run(harness.db, actorOf(harness, 'tom'), 'company.reviewUndo', { id: receipt });
  assert.equal(statusOf(tom), 404);
}

test('the next review moves twelve months from the date that was due, never into the past', () => {
  assert.equal(nextReviewAfter('2027-01-05', '2026-12-16'), '2028-01-05');
  assert.equal(nextReviewAfter('2025-06-01', '2026-12-16'), '2027-12-16');
  assert.equal(nextReviewAfter(null, '2026-12-16'), '2027-12-16');
});

test('a review due in 20 days shows in Key dates and on Today with Start review', async (t) => {
  const harness = await start();
  t.after(() => close(harness));
  const priya = await signIn(harness, 'priya');
  const brindle = companyNamed(harness, 'Brindle Creek Bakery');
  assert.equal(brindle.next_review_on, addDays(configuredToday(), 20));
  const keyDates = await (await get(harness, priya, '/key-dates?kind=company_review')).text();
  assert.match(keyDates, /Relationship review/);
  assert.match(keyDates, /Brindle Creek Bakery/);
  assert.match(keyDates, /In 20 days/);
  assert.match(keyDates, new RegExp(`/companies/${brindle.id}/review"`));
  assert.doesNotMatch(keyDates, /Loan [A-Z0-9-]+ matures/);
  const today = await (await get(harness, priya, '/')).text();
  assert.match(today, /Relationship review[\s\S]*?Brindle Creek Bakery/);
  const company = await (await get(harness, priya, `/companies/${brindle.id}`)).text();
  assert.match(company, /<h2>Relationship review<\/h2>|Relationship review<\/summary>/);
  assert.match(company, /Start review/);
});

test('Start review shows the sections; Save logs the review, moves the date and offers Undo', async (t) => {
  const harness = await start();
  t.after(() => close(harness));
  const priya = await signIn(harness, 'priya');
  const brindle = companyNamed(harness, 'Brindle Creek Bakery');
  const page = await (await get(harness, priya, `/companies/${brindle.id}/review`)).text();
  for (const section of [
    'Relationship',
    'Contacts and roles',
    'Related companies',
    'Total exposure',
    'Loans, maturities and ticklers',
    'Open deals',
    'Recent activity and open tasks',
    'Save the review',
  ]) {
    assert.ok(page.includes(section), section);
  }
  const expected = addMonths(brindle.next_review_on, 12);
  assert.match(page, new RegExp(`name="nextReviewOn"[^>]*value="${expected}"`));
  const saved = await post(harness, priya, `/companies/${brindle.id}/review`, {
    notes: 'Owner confirmed; second location next spring.',
    nextReviewOn: expected,
    taskTitle1: 'Collect the 2026 statements',
    taskDue1: addDays(configuredToday(), 30),
  });
  assert.equal(saved.status, 303);
  const back = new URL(saved.headers.get('location')!, 'http://local');
  assert.equal(back.pathname, `/companies/${brindle.id}`);
  assert.equal(companyNamed(harness, 'Brindle Creek Bakery').next_review_on, expected);
  const note = harness.db
    .prepare(
      `SELECT a.kind, a.body FROM activities a JOIN activity_links l ON l.activity_id = a.id
       WHERE l.company_id = ? AND a.subject = 'Relationship review: Brindle Creek Bakery'`,
    )
    .get(brindle.id) as { kind: string; body: string };
  assert.equal(note.kind, 'note');
  assert.match(note.body, /second location/);
  const task = harness.db
    .prepare("SELECT status FROM tasks WHERE title = 'Collect the 2026 statements'")
    .get() as { status: string };
  assert.equal(task.status, 'open');
  const landing = await (await get(harness, priya, `${back.pathname}${back.search}`)).text();
  assert.match(landing, /Saved\. Relationship review logged\. Next review/);
  const receipt = back.searchParams.get('receipt')!;
  assert.match(landing, new RegExp(`/reviews/${receipt}/undo`));
  assert.match(landing, /Relationship review: Brindle Creek Bakery/);

  await assertUndo(harness, priya, receipt, brindle);
});

test('an analyst may read the summary but not start or save a review', async (t) => {
  const harness = await start();
  t.after(() => close(harness));
  const lena = await signIn(harness, 'lena');
  const brindle = companyNamed(harness, 'Brindle Creek Bakery');
  assert.equal((await get(harness, lena, `/companies/${brindle.id}/review`)).status, 403);
  const save = await post(harness, lena, `/companies/${brindle.id}/review`, {
    nextReviewOn: '2028-01-01',
  });
  assert.equal(save.status, 403);
  const summary = await get(harness, lena, `/companies/${brindle.id}/prep?view=summary`);
  assert.equal(summary.status, 200);
});

test('the review date is set and cleared with a version check and the audit log', () => {
  const db = freshDatabase();
  const id = addCompany(db, 'Dated Co');
  run(db, ADMIN, 'company.setNextReview', { id, nextReviewOn: '2027-04-01' }, 1);
  const stale = () => run(db, ADMIN, 'company.setNextReview', { id, nextReviewOn: null }, 1);
  assert.equal(statusOf(stale), 409);
  run(db, ADMIN, 'company.setNextReview', { id, nextReviewOn: null }, 2);
  const audit = db
    .prepare("SELECT count(*) AS n FROM audit_log WHERE command = 'company.setNextReview'")
    .get() as { n: number };
  assert.equal(audit.n, 2);
  run(db, ADMIN, 'company.setNextReview', { id, nextReviewOn: configuredToday() }, 3);
  const dates = listKeyDates(db, {
    sight: sightOf(db, ADMIN),
    today: configuredToday(),
    days: 30,
    kind: 'company_review',
  });
  assert.deepEqual(
    dates.map((date) => date.title),
    ['Dated Co'],
  );
});
