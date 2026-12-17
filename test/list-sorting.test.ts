import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import { phoneAgent, withScope } from '../src/http/form-state.ts';
import { pageOf } from '../src/http/pages/paging.ts';
import { readSort, sortHref, sortRows } from '../src/http/pages/sorting.ts';
import { DEAL_DEFAULT_SORT, DEAL_SORT } from '../src/http/pages/deal-list-table.ts';
import { COMPANY_DEFAULT_SORT, COMPANY_SORT } from '../src/http/pages/company-list.ts';
import { CONTACT_DEFAULT_SORT } from '../src/http/pages/contact-list.ts';
import { LOAN_DEFAULT_SORT } from '../src/http/pages/loan-list.ts';
import { taskDefaultSort } from '../src/http/pages/tasks.ts';
import { addCompany, pipelineId } from './deal-helpers.ts';
import { ANALYST, BANKER, freshDatabase, run } from './helpers.ts';
import { startClient } from './sight-client.ts';

const query = (text: string) => new URLSearchParams(text);

test('a sort key outside the list own keys falls back to the default and never reaches SQL', () => {
  const bad = ['id', 'name; DROP TABLE deals', 'd.amount_cents', '__proto__', 'constructor', ''];
  for (const key of bad) {
    const params = query(`sort=${encodeURIComponent(key)}&dir=desc`);
    assert.deepEqual(readSort(params, DEAL_SORT, DEAL_DEFAULT_SORT), DEAL_DEFAULT_SORT, key);
  }
  assert.deepEqual(readSort(query('sort=amount&dir=desc'), DEAL_SORT, DEAL_DEFAULT_SORT), {
    key: 'amount',
    dir: 'desc',
  });
  assert.equal(
    readSort(query('sort=amount&dir=sideways'), DEAL_SORT, DEAL_DEFAULT_SORT).dir,
    'asc',
  );
});

test('each list sorts by its stated default', () => {
  assert.deepEqual(DEAL_DEFAULT_SORT, { key: 'close', dir: 'asc' });
  assert.deepEqual(COMPANY_DEFAULT_SORT, { key: 'name', dir: 'asc' });
  assert.deepEqual(CONTACT_DEFAULT_SORT, { key: 'name', dir: 'asc' });
  assert.deepEqual(LOAN_DEFAULT_SORT, { key: 'maturity', dir: 'asc' });
  assert.deepEqual(taskDefaultSort('mine'), { key: 'due', dir: 'asc' });
  assert.deepEqual(taskDefaultSort('done'), { key: 'completed', dir: 'desc' });
});

test('sorting puts empty values last in both directions and keeps ties in list order', () => {
  const rows = [
    { legal_name: 'b', city: null },
    { legal_name: 'a', city: 'Austin' },
    { legal_name: 'c', city: '' },
    { legal_name: 'd', city: 'Boston' },
  ] as Parameters<typeof COMPANY_SORT.city>[0][];
  const names = (sorted: typeof rows) => sorted.map((row) => row.legal_name).join('');
  assert.equal(names(sortRows(rows, COMPANY_SORT, { key: 'city', dir: 'asc' })), 'adbc');
  assert.equal(names(sortRows(rows, COMPANY_SORT, { key: 'city', dir: 'desc' })), 'dabc');
  assert.equal(names(sortRows(rows, COMPANY_SORT, { key: 'nope', dir: 'asc' })), 'bacd');
});

test('a header link keeps the filters, drops the page and flips the direction', () => {
  const params = query('status=all&owner=mine&page=3&moved=x&sort=amount&dir=asc');
  const href = sortHref(params, 'amount', { key: 'amount', dir: 'asc' });
  assert.equal(href, '?status=all&owner=mine&sort=amount&dir=desc');
  assert.match(sortHref(params, 'owner', { key: 'amount', dir: 'asc' }), /sort=owner&dir=asc/);
});

function addDeal(db: DatabaseSync, name: string, amount: number, closeOn: string | null) {
  const deal = run(db, BANKER, 'deal.create', {
    companyId: addCompany(db, `${name} Co`),
    pipelineId: pipelineId(db),
    product: 'term_loan',
    name,
    expectedCloseOn: closeOn,
  });
  db.prepare('UPDATE deals SET amount_cents = ? WHERE id = ?').run(amount, deal.id);
  return deal;
}

function order(text: string, names: string[]): string[] {
  return names
    .map((name) => [name, text.search(new RegExp(`>${name}</a\\s*>`))] as const)
    .sort((left, right) => left[1] - right[1])
    .map(([name]) => name);
}

test('the deals page sorts by close date by default and by any header link', async () => {
  const db = freshDatabase();
  addDeal(db, 'Alpha', 300_000, '2027-03-01');
  addDeal(db, 'Bravo', 100_000, '2027-01-01');
  addDeal(db, 'Charlie', 200_000, null);
  const client = await startClient(db);
  try {
    const names = ['Alpha', 'Bravo', 'Charlie'];
    const byClose = (await client.get(ANALYST, '/deals')).text;
    assert.deepEqual(order(byClose, names), ['Bravo', 'Alpha', 'Charlie']);
    assert.match(byClose, /<th scope="col"\s+aria-sort="ascending"\s*>\s*<a class="sort-link"/);
    const byAmount = (await client.get(ANALYST, '/deals?sort=amount&dir=desc')).text;
    assert.deepEqual(order(byAmount, names), ['Alpha', 'Charlie', 'Bravo']);
    assert.match(byAmount, /aria-sort="descending"/);
    const refused = await client.get(ANALYST, '/deals?sort=id%3BDROP');
    assert.equal(refused.status, 200);
    assert.deepEqual(order(refused.text, names), ['Bravo', 'Alpha', 'Charlie']);
    const companies = (await client.get(ANALYST, '/companies?sort=name&dir=desc')).text;
    assert.ok(companies.indexOf('Charlie Co') < companies.indexOf('Alpha Co'));
    const tasks = await client.get(ANALYST, '/tasks?tab=team&sort=owner');
    assert.equal(tasks.status, 200);
  } finally {
    client.close();
  }
});

test('a deal name that already says its company shows no second company link, and Status hides when filtered', async () => {
  const db = freshDatabase();
  run(db, BANKER, 'deal.create', {
    companyId: addCompany(db, 'Foxglove'),
    pipelineId: pipelineId(db),
    product: 'term_loan',
    name: 'Foxglove Term loan',
  });
  run(db, BANKER, 'deal.create', {
    companyId: addCompany(db, 'Hazel Dental'),
    pipelineId: pipelineId(db),
    product: 'term_loan',
    name: 'Equipment',
  });
  const client = await startClient(db);
  try {
    // With the Company column chosen away, the name carries the company only when it does not say it.
    const named = (await client.get(ANALYST, '/deals?cols=stage&cols=amount')).text;
    assert.doesNotMatch(named, />Foxglove<\/a>/);
    assert.match(named, />Hazel Dental<\/a>/);
    const open = (await client.get(ANALYST, '/deals')).text;
    assert.doesNotMatch(open, /<th[^>]*>(<a[^>]*>)?Status/);
    const everything = (await client.get(ANALYST, '/deals?status=all')).text;
    assert.match(everything, /Status/);
    assert.match(open, /<tr class="total">[\s\S]*Total \(2\)/);
  } finally {
    client.close();
  }
});

test('a phone browser gets pages of 25 rows and everyone else 50', () => {
  const rows = Array.from({ length: 60 }, (_, index) => index);
  const params = new URLSearchParams();
  assert.equal(pageOf(rows, params).rows.length, 50);
  assert.equal(
    withScope('/deals', undefined, () => pageOf(rows, params).rows.length, true),
    25,
  );
  assert.equal(
    phoneAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 26_0) Version/26.0 Mobile/15E148'),
    true,
  );
  assert.equal(phoneAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X) Chrome/130'), false);
});
