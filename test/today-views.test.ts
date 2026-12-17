import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { configuredToday } from '../src/dates.ts';
import { listKeyDates } from '../src/domain/key-dates.ts';
import { sightOf } from '../src/auth/sight.ts';
import type { Actor } from '../src/auth/actor.ts';
import { close, emailOf, get, post, signIn, start } from './files-harness.ts';
import type { Browser, Harness } from './files-harness.ts';

/** The Open deals tile counts product deals; relationships have their own place. */
const PRODUCT_ONLY =
  "pipeline_id IN (SELECT id FROM pipelines WHERE kind = 'product' AND referral_out = 0)";

async function today(harness: Harness, browser: Browser, query = ''): Promise<string> {
  return (await get(harness, browser, `/${query}`)).text();
}

/** The tiles with their hover tips taken out: each label back to its plain words. */
function plainTiles(page: string): string {
  return page
    .replace(/<button[^>]*class="tip-mark"[^>]*>[^<]*<\/button>/g, '')
    .replace(/<span role="tooltip"[^>]*>[^<]*<\/span>/g, '')
    .replace(/<a\s+class="tile-link"[^>]*>([^<]*)<\/a\s*>/g, '$1')
    .replace(/<\/?span[^>]*>/g, '');
}

function tileValue(page: string, label: string): string | undefined {
  const pattern = new RegExp(`<div class="label">${label}</div>\\s*<div class="value">([^<]*)<`);
  return pattern.exec(plainTiles(page))?.[1];
}

function occurrences(page: string, text: string): number {
  return page.split(text).length - 1;
}

const labelsOf = (page: string) =>
  [...plainTiles(page).matchAll(/<div class="label">([^<]*)<\/div>/g)].map(
    (match) => match[1] ?? '',
  );

function actorOf(harness: Harness, key: string): Actor {
  return harness.db
    .prepare('SELECT id, display_name AS name, role FROM users WHERE email = ?')
    .get(emailOf(key)) as unknown as Actor;
}

test('item 1: every tile label appears once for a banker, a manager and an admin', async () => {
  const harness = await start();
  for (const key of ['priya', 'marcus', 'dana']) {
    const browser = await signIn(harness, key);
    for (const scope of ['', '?scope=mine', '?scope=team']) {
      const labels = labelsOf(await today(harness, browser, scope));
      assert.deepEqual(
        labels.filter((label, at) => labels.indexOf(label) !== at),
        [],
        `${key} ${scope}`,
      );
    }
  }
  const priya = await today(harness, await signIn(harness, 'priya'));
  assert.equal(occurrences(plainTiles(priya), 'Calls this week'), 1);
  assert.equal(occurrences(plainTiles(priya), 'Meetings this week'), 1);
  await close(harness);
});

test('item 2: a banker sees Stuck and Closing soon, each deal in one group only', async () => {
  const harness = await start();
  const priya = await today(harness, await signIn(harness, 'priya'));
  assert.doesNotMatch(priya, /Deals needing attention/);
  const stuck = /Stuck \((\d+)\)[\s\S]*?<\/section>/.exec(priya)?.[0] ?? '';
  const closing = /Closing soon \((\d+)\)[\s\S]*?<\/section>/.exec(priya)?.[0] ?? '';
  const names = (section: string) =>
    [...section.matchAll(/class="attention-title" href="\/deals\/[^"]+">([^<]+)</g)].map(
      (match) => match[1],
    );
  assert.ok(names(stuck).length + names(closing).length > 0);
  for (const name of names(closing)) {
    assert.ok(!names(stuck).includes(name), name);
    assert.doesNotMatch(closing, /No activity|No next step|In stage/);
  }
  await close(harness);
});

test('item 3: a manager opens on team totals that leave out a walled team', async () => {
  const harness = await start();
  const { db } = harness;
  const marcus = await signIn(harness, 'marcus');
  const special = db.prepare("SELECT id FROM units WHERE name = 'Special Assets'").get() as {
    id: string;
  };
  const open = (where: string, ...params: string[]) =>
    (
      db
        .prepare(
          `SELECT count(*) AS n FROM deals WHERE status = 'open' AND ${where} AND ${PRODUCT_ONLY}`,
        )
        .get(...params) as { n: number }
    ).n;
  const walled = open('unit_id = ?', special.id);
  assert.ok(walled > 0, 'the demo has open Special Assets deals');
  const page = await today(harness, marcus);
  assert.equal(tileValue(page, 'Open deals'), String(open('unit_id != ?', special.id)));
  assert.match(page, /Calls this week/);
  assert.match(page, /Meetings this week/);
  assert.doesNotMatch(page, /Overdue tasks/);
  assert.ok(page.indexOf('Team pipeline') < page.indexOf('Overdue ('), 'team pipeline first');
  assert.ok(page.indexOf('scope-switch') < page.indexOf('class="tiles"'));
  assert.doesNotMatch(page, /Special Assets|Renee|Omar/);
  const priya = await today(harness, await signIn(harness, 'priya'));
  assert.doesNotMatch(priya, /scope-switch/);
  assert.ok(tileValue(priya, 'Overdue tasks') !== undefined);
  await close(harness);
});

test('item 3: Mine | Team is remembered in the settings of the person', async () => {
  const harness = await start();
  const marcus = await signIn(harness, 'marcus');
  assert.match(await today(harness, marcus, '?scope=mine'), /Overdue tasks/);
  assert.match(await today(harness, marcus), /Overdue tasks/);
  assert.doesNotMatch(await today(harness, marcus, '?scope=team'), /Overdue tasks/);
  assert.doesNotMatch(await today(harness, marcus), /Overdue tasks/);
  const saved = harness.db
    .prepare('SELECT list_owners FROM user_preferences WHERE user_id = ?')
    .get(actorOf(harness, 'marcus').id) as { list_owners: string } | undefined;
  assert.ok(saved?.list_owners.includes('"today":"team"'));
  await close(harness);
});

test('item 3: an admin sees the whole organisation and no zero personal tiles', async () => {
  const harness = await start();
  const dana = await signIn(harness, 'dana');
  const all = (
    harness.db
      .prepare(`SELECT count(*) AS n FROM deals WHERE status = 'open' AND ${PRODUCT_ONLY}`)
      .get() as {
      n: number;
    }
  ).n;
  assert.equal(tileValue(await today(harness, dana), 'Open deals'), String(all));
  const mine = await today(harness, dana, '?scope=mine');
  for (const value of [...mine.matchAll(/<div class="value">([^<]*)</g)].map((m) => m[1])) {
    assert.notEqual(value, '0');
  }
  await close(harness);
});

test('item 3: the manager Today lists the team key dates that /key-dates lists', async () => {
  const harness = await start();
  const { db } = harness;
  const marcus = actorOf(harness, 'marcus');
  const page = await today(harness, await signIn(harness, 'marcus'));
  const dates = listKeyDates(db, {
    sight: sightOf(db, marcus),
    today: configuredToday(),
    days: 30,
  });
  const overdue = dates.filter((date) => date.on < configuredToday());
  assert.ok(dates.length > 0);
  assert.match(page, new RegExp(`Team key dates \\(${dates.length}`));
  for (const date of dates.slice(0, 10)) {
    assert.ok(page.includes(date.title.replaceAll("'", '&#39;')), date.title);
  }
  const listing = await (
    await get(harness, await signIn(harness, 'marcus'), '/key-dates?days=30')
  ).text();
  for (const date of overdue) {
    assert.ok(listing.includes(date.title.replaceAll("'", '&#39;')), date.title);
  }
  await close(harness);
});

test('item 4: the next meeting leads the phone Today, with Prep and Log it', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  assert.doesNotMatch(await today(harness, priya), /Next meeting/);
  await post(harness, priya, '/me/outlook/connect');
  const page = await today(harness, priya);
  const card =
    /<div class="today-block b-next">[\s\S]*?<\/section>\s*<\/div>/.exec(page)?.[0] ?? '';
  assert.match(card, /Next meeting/);
  assert.match(
    card,
    /class="button"\s+href="\/companies\/[0-9a-f-]+\/prep\?meeting=[0-9a-f-]+"\s*>Prep/,
  );
  assert.match(card, /href="\/meetings\/after\?activity=[0-9a-f-]+"\s*>Log it/);
  const css = readFileSync(new URL('../src/http/static/phone-pages.css', import.meta.url), 'utf8');
  const order = ['b-tiles', 'b-next', 'b-overdue', 'b-due', 'b-stuck'].map((name) =>
    Number(new RegExp(`\\.${name} \\{\\s*order: (-?\\d+)`).exec(css)?.[1]),
  );
  assert.deepEqual(
    order,
    [...order].sort((left, right) => left - right),
  );
  assert.match(css, /max-width: 640px/);
  // The tiles lead the phone Today: their order is below every other block's, and only on a phone.
  const phoneRules = css.slice(css.indexOf('/* Today on a phone'));
  const orders = [...phoneRules.matchAll(/order: (-?\d+)/g)].map((match) => Number(match[1]));
  assert.equal(Math.min(...orders), order[0]);
  assert.equal(orders.filter((value) => value === order[0]).length, 1);
  assert.equal(css.indexOf('.b-tiles {'), css.lastIndexOf('.b-tiles {'), 'one phone-only rule');
  assert.ok(css.indexOf('.b-tiles {') > css.indexOf('/* Today on a phone'));
  assert.match(page, /class="today-block b-tiles"/);
  assert.match(page, /<details class="phone-fold">\s*<summary>Upcoming this week/);
  assert.match(page, /<details class="phone-fold">\s*<summary>Key dates/);
  await close(harness);
});

test('item 5: Weighted pipeline explains itself', async () => {
  const harness = await start();
  for (const key of ['priya', 'marcus']) {
    const page = await today(harness, await signIn(harness, key));
    assert.match(page, /aria-label="What is Weighted pipeline\?"/);
    assert.match(page, /role="tooltip" id="tip-\d+" class="tip-text">Each open deal&#39;s amount/);
    assert.doesNotMatch(page, /class="hint"|title="Amount/);
  }
  await close(harness);
});
