import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runBuilder } from '../src/reports/builder-sql.ts';
import type { BuilderDefinition } from '../src/reports/builder-definition.ts';
import { close, get, signIn, start } from './files-harness.ts';

const definition = (object: string, columns: string[]): BuilderDefinition => ({
  schemaVersion: 1,
  object,
  columns,
  filters: [],
  groupBy: null,
  groupBy2: null,
  sort: null,
  limit: 50,
});

test('the report builder says "is one of" and "at least", not Eq and Gte', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  const text = await (await get(harness, priya, '/reports/builder?object=deals&col=name')).text();
  for (const words of ['is', 'is not', 'is one of', 'at least', 'at most', 'between']) {
    assert.match(text, new RegExp(`<option value="[a-z_]+" [^>]*>${words}</option>`));
  }
  assert.doesNotMatch(text, />(Eq|Neq|In|Gte|Lte)</);
  await close(harness);
});

test('stage and pipeline filters offer a choice list, not a text box', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  const query = 'object=deals&col=name&f0field=stage&f0op=eq&f1field=pipeline&f1op=eq';
  const text = await (await get(harness, priya, `/reports/builder?${query}`)).text();
  const stage = /<select name="f0value"[^>]*>([\s\S]*?)<\/select>/.exec(text)?.[1] ?? '';
  const pipeline = /<select name="f1value"[^>]*>([\s\S]*?)<\/select>/.exec(text)?.[1] ?? '';
  const stages = harness.db
    .prepare('SELECT DISTINCT name FROM pipeline_stages WHERE archived = 0')
    .all();
  assert.ok(stages.length > 0);
  for (const row of stages) {
    assert.ok(stage.includes(`>${String(row.name)}</option>`), `${String(row.name)} missing`);
  }
  const first = harness.db.prepare('SELECT name FROM pipelines WHERE archived = 0').get();
  assert.ok(pipeline.includes(`>${String(first?.name)}</option>`));
  assert.doesNotMatch(text, /<input[^>]*name="f0value"/);
  await close(harness);
});

test('columns sit under sub-headings by the record they come from', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  const text = await (await get(harness, priya, '/reports/builder?object=deals&col=name')).text();
  const columns = text.slice(text.indexOf('class="builder-columns"'));
  const headings = [...columns.matchAll(/<h4>([^<]*)<\/h4>/g)].map((match) => match[1]);
  assert.equal(headings[0], 'Deal');
  for (const heading of ['Company', 'Owner and team', 'Referral source', 'Activity and tasks']) {
    assert.ok(headings.includes(heading), `${heading} is missing from ${headings.join(', ')}`);
  }
  const company = columns.slice(columns.indexOf('<h4>Company</h4>'));
  assert.match(company.slice(0, company.indexOf('</div>')), /Annual revenue|Legal name|Company/);
  await close(harness);
});

test('the Company column of a report row links to the company', async () => {
  const harness = await start();
  const section = runBuilder(harness.db, definition('deals', ['name', 'company']));
  assert.ok(section.rows.length > 0);
  for (const cells of section.rows) {
    const company = cells[1];
    assert.ok(company && typeof company === 'object' && 'href' in company);
    assert.match(String(company.href), /^\/companies\//);
  }
  const loans = runBuilder(harness.db, definition('loans', ['loan_number', 'borrower']));
  assert.ok(loans.rows.every((cells) => typeof cells[1] === 'object'));
  await close(harness);
});

test('with the demo strip on, the sidebar is padded by the strip height', () => {
  const shell = readFileSync(new URL('../src/http/static/shell.css', import.meta.url), 'utf8');
  assert.match(shell, /body:has\(\.demo-banner\) \.sidebar \{\s*padding-bottom: calc\(.*--strip-h/);
  const phone = readFileSync(new URL('../src/http/static/phone.css', import.meta.url), 'utf8');
  assert.match(phone, /body:has\(\.demo-banner\) \{\s*--strip-h: 0px/);
});
