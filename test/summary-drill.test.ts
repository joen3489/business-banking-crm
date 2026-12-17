import assert from 'node:assert/strict';
import { test } from 'node:test';
import { configuredToday } from '../src/dates.ts';
import { ADMIN } from './helpers.ts';
import { buildTeams, crawl } from './sight-harness.ts';

/** The tile's link, found by its label. Tile links are drawn on the label inside the tile. */
function tileHref(text: string, label: string): string {
  const anchor = new RegExp(`<a[^>]*href="([^"]+)"[^>]*>\\s*${label}\\s*</a`).exec(text);
  const tile = new RegExp(
    `<a\\s+class="tile[^"]*"\\s+href="([^"]+)"[^>]*>\\s*<div class="label">${label}<`,
  ).exec(text);
  const href = anchor?.[1] ?? tile?.[1];
  assert.ok(href, `tile ${label} links somewhere`);
  return href.replaceAll('&amp;', '&');
}

/** The deals list's Total row amount, as shown. */
function totalOf(text: string): string {
  return /<tr class="total">[\s\S]*?<strong>(\$[\d,]+)<\/strong>/.exec(text)?.[1] ?? '';
}

function world() {
  const fixture = buildTeams();
  const today = configuredToday();
  const set = (name: string, sql: string, ...values: string[]) =>
    fixture.db.prepare(`UPDATE deals SET ${sql} WHERE name = ?`).run(...values, name);
  set(
    'North deal',
    "amount_cents = 4200000, forecast_category = 'commit', expected_close_on = ?",
    today,
  );
  set(
    'South deal',
    "amount_cents = 1500000, forecast_category = 'pipeline', expected_close_on = ?",
    today,
  );
  set(
    'East deal',
    "amount_cents = 7777700, forecast_category = 'commit', expected_close_on = ?",
    today,
  );
  return fixture;
}

test('each executive tile links to the deals behind it, and the list totals the tile', async () => {
  const { db, units } = world();
  const summary = `/reports/summary?period=q0&team=${units.root}`;
  const page = (await crawl(db, ADMIN, [summary]))[summary]?.text ?? '';
  const commit = tileHref(page, 'Commit');
  assert.match(commit, /^\/deals\?/);
  assert.match(commit, /forecast=commit/);
  assert.match(commit, /period=q0/);
  assert.match(commit, /status=open/);
  const pipeline = tileHref(page, 'Pipeline');
  assert.match(pipeline, /forecast=pipeline/);
  for (const label of ['Closed', 'Stuck deals', 'Won this month', 'Lost this month']) {
    assert.match(tileHref(page, label), /^\/deals\?/, label);
  }
  const lists = await crawl(db, ADMIN, [commit, pipeline]);
  const commitList = lists[commit]?.text ?? '';
  assert.match(commitList, /North deal/);
  assert.match(commitList, /East deal/);
  assert.doesNotMatch(commitList, /South deal/);
  assert.equal(totalOf(commitList), '$119,777');
  assert.match(page, /Exactly \$119,777\./, 'the tile tip carries the exact figure');
  assert.match(lists[pipeline]?.text ?? '', /South deal/);
});

test('the summary picks a team and a period with a plain GET form', async () => {
  const { db, units } = world();
  const path = `/reports/summary?period=q1&team=${units.north}`;
  const text = (await crawl(db, ADMIN, [path]))[path]?.text ?? '';
  assert.match(
    text,
    /<form class="filters summary-pick" method="get" action="\/reports\/summary">/,
  );
  assert.match(text, /<option value="q1" selected>/);
  assert.match(text, new RegExp(`<option value="${units.north}" selected>`));
  assert.match(text, /North, Q1 \d{4}\./);
  assert.match(tileHref(text, 'Commit'), new RegExp(`team=${units.north}`));
  assert.match(text, /href="\/reports\/summary\?period=q1&amp;team=[^"]*&amp;view=print"/);
});

test('the print layout drops the pickers and says how to print', async () => {
  const { db } = world();
  const path = '/reports/summary?view=print';
  const text = (await crawl(db, ADMIN, [path]))[path]?.text ?? '';
  assert.match(text, /class="exec-summary print-view"/);
  assert.match(text, /class="print-bar"/);
  assert.match(text, /Back to the summary/);
  assert.doesNotMatch(text, /summary-pick/);
});

test('a Commercial manager cannot reach a walled team through the deals drill filters', async () => {
  const { db, units, actors } = world();
  const paths = [
    `/deals?team=${units.east}&forecast=commit&period=q0`,
    `/deals?team=&forecast=commit&period=q0`,
    `/deals?stuck=1`,
  ];
  const pages = await crawl(db, actors.northManager, paths);
  for (const path of paths) {
    assert.equal(pages[path]?.status, 200, path);
    assert.doesNotMatch(pages[path]?.text ?? '', /East deal|77,777/, path);
    assert.doesNotMatch(pages[path]?.text ?? '', new RegExp(`<option value="${units.east}"`));
  }
  assert.match(pages[paths[1] ?? '']?.text ?? '', /North deal/);
});
