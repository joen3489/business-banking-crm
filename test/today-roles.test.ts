import assert from 'node:assert/strict';
import { test } from 'node:test';
import { configuredToday } from '../src/dates.ts';
import { addDays } from '../src/domain/key-dates.ts';
import { analystDeskSection } from '../src/http/pages/today-analyst.ts';
import { stuckDealsSection } from '../src/http/pages/today-attention.ts';
import { teamKeyDatesSection } from '../src/http/pages/today-team.ts';
import { close, emailOf, get, post, signIn, start } from './files-harness.ts';
import type { Browser, Harness } from './files-harness.ts';
import { ADMIN, run } from './helpers.ts';
import { buildTeams } from './sight-harness.ts';

async function today(harness: Harness, browser: Browser, query = ''): Promise<string> {
  return (await get(harness, browser, `/${query}`)).text();
}

function blockOf(page: string, name: string): string {
  const start = page.indexOf(`<div class="today-block b-${name}">`);
  if (start < 0) {
    return '';
  }
  const next = page.indexOf('<div class="today-block', start + 10);
  return page.slice(start, next < 0 ? undefined : next);
}

/** Each tile's label in plain words: the tip's "What is <label>?" button names it. */
const tileLabels = (block: string) =>
  [...block.matchAll(/<div class="label">[\s\S]*?aria-label="What is ([^"?]*)\?"/g)].map(
    (match) => match[1],
  );

function userId(harness: Harness, key: string): string {
  const row = harness.db.prepare('SELECT id FROM users WHERE email = ?').get(emailOf(key)) as {
    id: string;
  };
  return row.id;
}

test('a banker sees one row of five tiles with tips, and the other figures in a strip after Closing soon', async () => {
  const harness = await start();
  const page = await today(harness, await signIn(harness, 'priya'));
  const labels = tileLabels(blockOf(page, 'tiles'));
  assert.equal(labels.length, 5);
  assert.deepEqual(labels.slice(0, 4), [
    'Overdue tasks',
    'Due today',
    'Open deals',
    'Weighted pipeline',
  ]);
  assert.match(labels[4] ?? '', /^Booked this (quarter|month)$|^Won this month$/);
  const tiles = blockOf(page, 'tiles');
  assert.equal(tiles.split('class="tip-mark"').length - 1, 5, 'every tile carries a tip');
  const strip = blockOf(page, 'strip');
  assert.match(strip, /This week and this month/);
  assert.match(strip, /Calls this week/);
  assert.ok(page.indexOf('b-closing') < page.indexOf('b-strip'));
  for (const label of labels) {
    assert.doesNotMatch(strip, new RegExp(`>${label ?? ''}<`));
  }
  await close(harness);
});

test('prospects to contact today sit under Due today; Stuck rows act and explain; old tasks cap at 90 days', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  const page = await today(harness, priya);
  const prospects = blockOf(page, 'prospects');
  assert.match(prospects, /Prospects to contact today \(\d+\)/);
  assert.match(prospects, /href="\/prospecting\/[0-9a-f-]+\?due=today"/);
  assert.ok(page.indexOf('b-due') < page.indexOf('b-prospects'));
  assert.ok(page.indexOf('b-prospects') < page.indexOf('b-stuck'));
  assert.doesNotMatch(blockOf(page, 'prospecting'), /to contact today/);
  const stuck = blockOf(page, 'stuck');
  assert.match(stuck, /Stuck \(\d+\)<\/span><button[^>]*aria-label="What is Stuck\?"/);
  assert.match(stuck, /class="tip-text">A deal is stuck when/);
  assert.match(stuck, /href="\/deals\/[0-9a-f-]+\?add=log-call#log-call">Log a call/);
  assert.match(stuck, /href="\/deals\/[0-9a-f-]+\?add=edit#edit">Set next step/);
  assert.match(stuck, /<div class="sub">[\s\S]*?(no activity|no next step|in stage|past)/i);
  const deal = /href="\/deals\/([0-9a-f-]+)\?add=edit#edit"/.exec(stuck)?.[1] ?? '';
  const dealPage = await (await get(harness, priya, `/deals/${deal}?add=edit#edit`)).text();
  assert.match(dealPage, /<details class="add" id="edit" open>/);
  assert.match(dealPage, /name="nextStep"/);
  harness.db
    .prepare('UPDATE tasks SET due_on = ? WHERE owner_id = ? AND status = ?')
    .run(addDays(configuredToday(), -120), userId(harness, 'priya'), 'open');
  const late = blockOf(await today(harness, priya), 'overdue');
  assert.match(late, /Over 90 days overdue/);
  assert.doesNotMatch(late, /120 days overdue/);
  await close(harness);
});

test('the Outlook line shows until the calendar is read', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  const before = await today(harness, priya);
  assert.match(before, /<a href="\/me\/outlook">Connect Outlook<\/a> to see today's meetings here/);
  await post(harness, priya, '/me/outlook/connect');
  assert.doesNotMatch(await today(harness, priya), /to see today's meetings here/);
  await close(harness);
});

test('manager team key dates link the company and the banker, whose key dates open filtered', async () => {
  const harness = await start();
  const marcus = await signIn(harness, 'marcus');
  const dates = blockOf(await today(harness, marcus), 'key-dates');
  assert.match(dates, /Team key dates/);
  assert.match(dates, /class="attention-title" href="\/companies\/[0-9a-f-]+"/);
  assert.match(dates, /<a href="\/loans\/[0-9a-f-]+">Loan /);
  const owner = /href="\/key-dates\?owner=([^"]+)">([^<]+)</.exec(dates);
  assert.ok(owner, 'a banker name links to their key dates');
  const listing = await (
    await get(harness, marcus, `/key-dates?owner=${owner[1] ?? ''}&days=30`)
  ).text();
  assert.match(listing, new RegExp(`<option value="${owner[1] ?? ''}" selected>`));
  const rows = [...listing.matchAll(/<tr>[\s\S]*?<\/tr>/g)].map((match) => match[0]).slice(1);
  assert.ok(rows.length > 0);
  for (const row of rows) {
    assert.ok(row.includes(owner[2] ?? ''), row);
  }
  await close(harness);
});

test('an analyst sees the report desk instead of tiles and empty task cards', async () => {
  const harness = await start();
  const page = await today(harness, await signIn(harness, 'lena'));
  assert.match(page, /Data quality/);
  assert.match(page, /href="\/reports\/missing-fields">\d+ open records missing a required field/);
  assert.match(page, /\d+ possible duplicate companies/);
  assert.match(page, /Last Tableau read: /);
  assert.match(page, /Saved reports/);
  assert.match(page, /href="\/reports\/pipeline">Pipeline</);
  assert.doesNotMatch(page, /href="\/reports\/tableau-drift"/);
  assert.doesNotMatch(page, /class="tiles"|nothing is overdue|Stuck|Connect Outlook/);
  await close(harness);
});

test('sight: the analyst desk, Stuck and team key dates leave out a walled team', () => {
  const fixture = buildTeams();
  const { db, actors, deals, companyId } = fixture;
  run(db, ADMIN, 'customField.create', {
    object: 'deal',
    label: 'Region',
    kind: 'text',
    required: true,
  });
  const desk = String(analystDeskSection(db, actors.northAnalyst, configuredToday()));
  assert.match(desk, />2 open records missing a required field</);
  // Past the grace period, every fixture deal (no next step) is stuck for whoever sees it.
  db.prepare("UPDATE deals SET created_at = '2020-01-01T00:00:00.000Z'").run();
  const stuck = String(stuckDealsSection(db, actors.northManager, configuredToday()));
  assert.match(stuck, /North deal/);
  assert.doesNotMatch(stuck, /East deal|east-banker/);
  const loan = (actor: typeof actors.eastBanker, dealId: string, number: string) =>
    run(db, actor, 'loan.create', {
      borrowerCompanyId: companyId,
      dealId,
      product: 'term_loan',
      originalAmountCents: 100_000,
      loanNumber: number,
      status: 'booked',
      maturityOn: addDays(configuredToday(), 10),
    });
  loan(actors.eastBanker, deals.east, 'EAST-1');
  loan(actors.northBanker, deals.north, 'NORTH-1');
  const dates = String(teamKeyDatesSection(db, actors.northManager, configuredToday()));
  assert.match(dates, /NORTH-1/);
  assert.doesNotMatch(dates, /EAST-1|east-banker/);
});
