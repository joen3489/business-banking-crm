import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { shownKeys } from '../src/domain/list-columns.ts';
import { run } from './helpers.ts';
import { addCompany, pipelineId } from './deal-helpers.ts';
import { buildTeams } from './sight-harness.ts';
import { startClient } from './sight-client.ts';

test('the Deals list shows Company by default, in the page and its CSV', async () => {
  assert.deepEqual(shownKeys('deals').slice(0, 3), ['name', 'company', 'stage']);
  const { db, actors } = buildTeams();
  run(db, actors.northBanker, 'deal.create', {
    companyId: addCompany(db, 'Lantern Bay Outfitters'),
    pipelineId: pipelineId(db, 'commercial'),
    product: 'term_loan',
    name: 'Fleet refresh',
  });
  const client = await startClient(db);
  try {
    const page = await client.get(actors.northBanker, '/deals?view=standard');
    assert.equal(page.status, 200);
    const head = page.text.slice(page.text.indexOf('<thead>'), page.text.indexOf('</thead>'));
    assert.match(head, /Company/);
    assert.match(
      page.text,
      /<td data-label="Company" class="c-company">\s*<a href="\/companies\/[^"]+">Lantern Bay Outfitters<\/a>/,
    );
    // The phone row has no Company column, so the company stays under the name there.
    assert.match(
      page.text,
      /<div class="sub phone-company"><a href="\/companies\/[^"]+">Lantern Bay Outfitters<\/a>/,
    );
    const css = readFileSync(new URL('../src/http/static/lists.css', import.meta.url), 'utf8');
    assert.match(css, /\.deal-rows \.phone-company \{\s*display: none;/);
    assert.match(css, /tr\.deal-row \.phone-company \{\s*display: block;/);
    const box = /<input\s+type="checkbox"\s+name="cols"\s+value="company"\s+checked/;
    assert.match(page.text, box, 'ticked in the Columns form');
    const csv = await client.get(actors.northBanker, '/deals.csv');
    assert.match(csv.text, /Deal,Company,/);
  } finally {
    client.close();
  }
});

test('columns someone chose and saved stay as they were: Company is not added to them', async () => {
  const { db, actors, units } = buildTeams();
  const client = await startClient(db);
  try {
    const saved = await client.post(actors.northManager, '/views', {
      list: 'deals',
      name: 'Amounts only',
      query: 'status=open&cols=amount&cols=owner',
      sharedUnitId: units.north,
    });
    assert.equal(saved.status, 303);
    const view = (await client.get(actors.northManager, saved.location ?? '')).text;
    const head = view.slice(view.indexOf('<thead>'), view.indexOf('</thead>'));
    assert.doesNotMatch(head, /Company/);
    assert.match(head, /Amount/);
  } finally {
    client.close();
  }
});
