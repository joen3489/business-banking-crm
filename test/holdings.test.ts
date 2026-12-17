import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sightOf } from '../src/auth/sight.ts';
import { holdingsOf } from '../src/domain/holdings.ts';
import { crawl } from './sight-harness.ts';
import { LOAN_HEADER, LOAN_VIEW, command, scalar, setup, sync } from './tableau-harness.ts';
import type { Demo } from './tableau-harness.ts';
import { actorOf } from './tableau-report-kit.ts';

const SPECIAL_ROW = 'SA-2001,x,Tom Reyes,"$987,654.00",9,2027-01-01';

/** The demo with only the walled Special Assets loan on the loan feed, and its borrower. */
async function walledDemo(): Promise<{ demo: Demo; company: string }> {
  const demo = setup();
  await sync(demo, demo.bookId);
  await sync(demo, demo.loanId, { [LOAN_VIEW]: [LOAN_HEADER, SPECIAL_ROW].join('\n') });
  const sql = "SELECT borrower_company_id FROM loans WHERE loan_number = 'SA-2001'";
  return { demo, company: String(scalar(demo.db, sql)) };
}

function families(demo: Demo, key: string, company: string): string[] {
  return [...holdingsOf(demo.db, sightOf(demo.db, actorOf(demo.db, key)), company).keys()].sort();
}

function mapBalance(demo: Demo, family: string | null): void {
  command(demo, 'holdingColumn.map', {
    feedId: demo.loanId,
    columnKey: 'outstanding_balance',
    family,
  });
}

test('only mapped Tableau columns count as holdings; clearing the mapping takes it away', async () => {
  const { demo, company } = await walledDemo();
  const before = families(demo, 'renee', company);
  assert.ok(!before.includes('cards'), String(before));
  mapBalance(demo, 'cards');
  assert.ok(families(demo, 'renee', company).includes('cards'));
  mapBalance(demo, null);
  assert.deepEqual(families(demo, 'renee', company), before);
  const refused = () =>
    command(demo, 'holdingColumn.map', { feedId: demo.loanId, columnKey: 'nope', family: 'cards' });
  assert.throws(refused, /Column not found/);
  const audits = Number(
    scalar(demo.db, "SELECT count(*) FROM audit_log WHERE record_type = 'holding_column'"),
  );
  assert.ok(audits >= 4, String(audits));
});

test('the company grid reads held, open and empty families as one, with the feed and date', async () => {
  const { demo, company } = await walledDemo();
  mapBalance(demo, 'cards');
  const renee = actorOf(demo.db, 'renee');
  const path = `/companies/${company}`;
  const text = (await crawl(demo.db, renee, [path]))[path]?.text ?? '';
  assert.match(text, /Holds now/);
  assert.match(text, /Total deposits: \$317,500\.00 \(Commercial book of business, as of /);
  assert.match(text, /Outstanding balance: \$987,654\.00 \(/);
  assert.match(text, /Does not have/);
  assert.match(text, /No open deal|Not yet discussed/);
  assert.match(text, /Start a deal/);
});

test('the cross-sell report lists holders without a family, with Start a deal and a CSV', async () => {
  const { demo, company } = await walledDemo();
  const name = String(scalar(demo.db, 'SELECT legal_name FROM companies WHERE id = ?', company));
  const paths = [
    '/reports/cross-sell?owner=&family=treasury',
    '/reports/cross-sell.csv?owner=&family=treasury',
  ];
  const pages = await crawl(demo.db, demo.admin, paths);
  const page = pages[paths[0] as string]?.text ?? '';
  assert.match(page, new RegExp(name));
  assert.match(page, new RegExp(`companyId=${company}&amp;family=treasury">Start a deal`));
  assert.equal(pages[paths[1] as string]?.status, 200);
  assert.match(pages[paths[1] as string]?.text ?? '', new RegExp(name));
});
