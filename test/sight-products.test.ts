import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pipelineId } from './deal-helpers.ts';
import { run } from './helpers.ts';
import { buildTeams, crawl } from './sight-harness.ts';

/** Pages with the per-session tokens blanked, so two crawls compare byte for byte. */
function stable(crawls: unknown): unknown {
  return JSON.parse(
    JSON.stringify(crawls)
      .replaceAll(/name=\\"(_csrf|idempotencyKey)\\" value=\\"[0-9a-f-]+\\"/g, 'token')
      .replaceAll(/suggest-(\w+)-\d+/g, 'suggest-$1'),
  );
}

const PATHS = [
  '/deals?owner=&family=merchant_services',
  '/deals.csv?owner=&status=all&family=merchant_services',
  '/boards/cards?owner=&family=merchant_services',
  '/reports/pipeline?owner=&family=merchant_services',
  '/reports/pipeline.csv?owner=&family=merchant_services',
  '/reports/forecast?owner=&family=merchant_services',
  '/pipeline?owner=team',
  '/admin/products',
  '/admin/pipelines',
];

test("East's product deals reach no product filter, product section or settings page of North", async () => {
  const { db, actors, companyId } = buildTeams();
  const viewers = [actors.northBanker, actors.northManager, actors.northAnalyst];
  const before = await Promise.all(viewers.map((viewer) => crawl(db, viewer, PATHS)));
  run(db, actors.eastBanker, 'deal.create', {
    companyId,
    pipelineId: pipelineId(db, 'cards'),
    product: 'merchant_processing',
    name: 'East terminals',
    requestedAmountCents: 987_654_00,
    expectedCloseOn: '2026-12-20',
  });
  const after = await Promise.all(viewers.map((viewer) => crawl(db, viewer, PATHS)));
  assert.deepEqual(stable(after), stable(before));
  const east = await crawl(db, actors.eastBanker, ['/deals?owner=&family=merchant_services']);
  assert.match(east['/deals?owner=&family=merchant_services']?.text ?? '', /East terminals/);
  assert.equal(before[0]?.['/admin/products']?.status, 403);
});
