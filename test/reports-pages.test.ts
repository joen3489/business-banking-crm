import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatWholeDollars } from '../src/money.ts';
import { sightOf } from '../src/auth/sight.ts';
import { openBoardDeals } from '../src/http/pages/board-data.ts';
import { configuredToday } from '../src/dates.ts';
import { pipelineId, stageId } from './deal-helpers.ts';
import { ANALYST, BANKER, MANAGER, run } from './helpers.ts';
import { csvLines, makeDeal, reader, start } from './reports-harness.ts';

const SLUGS = ['pipeline', 'conversion', 'cycle-time', 'referrals', 'maturities', 'activity'];

test('the index lists every report and each page and CSV renders for an analyst', async () => {
  const harness = await start();
  try {
    const get = reader(harness, ANALYST);
    const index = await get('/reports');
    assert.equal(index.status, 200);
    for (const slug of SLUGS) {
      assert.match(index.text, new RegExp(`href="/reports/${slug}"`));
      const view = await get(`/reports/${slug}`);
      assert.equal(view.status, 200, slug);
      assert.match(view.text, /<form class="filters"/);
      const csv = await get(`/reports/${slug}.csv`);
      assert.equal(csv.status, 200, slug);
      assert.match(csv.type ?? '', /text\/csv/);
    }
  } finally {
    harness.server.close();
  }
});

/** The stage table, then the by-product table, each matching its own CSV row for row. */
async function sameRowsAsCsv(
  get: (path: string) => Promise<{ text: string }>,
  page: string,
  stageLines: number,
): Promise<void> {
  const split = page.indexOf('Open deals by product');
  assert.ok(split > 0);
  const rows = page.slice(0, split).match(/<tr/g) ?? [];
  assert.equal(rows.length - 1, stageLines - 1);
  const products = csvLines((await get('/reports/pipeline.csv?section=pipeline-products')).text);
  const productRows = page.slice(split).match(/<tr/g) ?? [];
  assert.equal(productRows.length - 1, products.length - 1);
  const term = products.find((row) => row[0] === 'Commercial lending' && row[1] === 'Term loan');
  assert.equal(term?.[2], '2');
}

test('pipeline report totals equal the board for the same filters, and the CSV matches', async () => {
  const harness = await start();
  try {
    const { db } = harness;
    makeDeal(db, 'Alpha');
    makeDeal(db, 'Bravo', { requestedAmountCents: 250_000, product: 'equipment' });
    const moved = makeDeal(db, 'Charlie', { requestedAmountCents: 333_333 });
    run(
      db,
      BANKER,
      'deal.move',
      { id: moved.id, stageId: stageId(db, pipelineId(db), 'underwriting') },
      1,
    );
    const get = reader(harness, MANAGER);
    for (const query of ['', '?product=equipment', '?owner=unassigned']) {
      const deals = openBoardDeals(
        db,
        pipelineId(db),
        {
          owner: query.includes('owner') ? 'unassigned' : '',
          product: query.includes('product') ? 'equipment' : '',
          close: '',
        },
        MANAGER.id,
        configuredToday(),
        sightOf(db, MANAGER),
      );
      const cents = deals.reduce((sum, deal) => sum + (deal.amount_cents ?? 0), 0);
      const weighted = deals.reduce(
        (sum, deal) => sum + Math.round(((deal.amount_cents ?? 0) * deal.probability_bps) / 10_000),
        0,
      );
      const csv = csvLines((await get(`/reports/pipeline.csv${query}`)).text);
      const total = csv.find((row) => row[0] === 'Commercial lending' && row[1] === 'Total');
      assert.deepEqual(total?.slice(2, 5), [
        String(deals.length),
        (cents / 100).toFixed(2),
        (weighted / 100).toFixed(2),
      ]);
      const view = (await get(`/reports/pipeline${query}`)).text;
      assert.ok(view.includes(formatWholeDollars(weighted)));
    }
    const board = (await get('/boards/commercial')).text;
    const all = csvLines((await get('/reports/pipeline.csv')).text);
    const total = all.find((row) => row[0] === 'Commercial lending' && row[1] === 'Total') ?? [];
    const underwriting = all.find((row) => row[1] === 'Underwriting') ?? [];
    assert.equal(total[2], '3');
    assert.equal(underwriting[2], '1');
    assert.ok(board.includes(formatWholeDollars(Number(underwriting[3]) * 100)));
    assert.ok(board.includes(formatWholeDollars(Math.round(Number(underwriting[4]) * 100))));
    const page = (await get('/reports/pipeline')).text.replace(/<figure[\s\S]*?<\/figure>/g, '');
    await sameRowsAsCsv(get, page, all.length);
  } finally {
    harness.server.close();
  }
});

test('filters narrow results and a bad date range falls back to this quarter', async () => {
  const harness = await start();
  try {
    makeDeal(harness.db, 'Alpha');
    const get = reader(harness, MANAGER);
    const everyone = csvLines(
      (await get('/reports/conversion.csv?from=2000-01-01&to=2099-12-31')).text,
    );
    const commercial = everyone.find((row) => row[0] === 'Commercial lending');
    assert.equal(commercial?.[1], '1');
    const past = csvLines(
      (await get('/reports/conversion.csv?from=2000-01-01&to=2000-12-31')).text,
    );
    assert.equal(past.find((row) => row[0] === 'Commercial lending')?.[1], '0');
    const one = csvLines(
      (
        await get(
          `/reports/conversion.csv?from=2000-01-01&to=2099-12-31&pipeline=${pipelineId(harness.db)}`,
        )
      ).text,
    );
    assert.equal(one.length, 2);
    const backwards = (await get('/reports/conversion?from=2099-01-01&to=2000-01-01')).text;
    assert.match(backwards, /name="from"[^>]*value="\d{4}-\d{2}-01"/);
    const unknown = await get('/reports/conversion.csv?section=nope');
    assert.equal(unknown.status, 404);
  } finally {
    harness.server.close();
  }
});
