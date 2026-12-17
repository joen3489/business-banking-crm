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

test("East's product deals reach no North share of basket, relationship card or report", async () => {
  const { db, actors, companyId } = buildTeams();
  const relationship = run(db, actors.northBanker, 'deal.startRelationship', { companyId });
  const paths = [
    `/companies/${companyId}`,
    `/deals/${relationship.id}`,
    '/boards/relationships?owner=',
    '/reports/relationships?owner=',
    '/reports/relationships.csv?owner=',
  ];
  const viewers = [actors.northBanker, actors.northManager, actors.northAnalyst];
  const before = await Promise.all(viewers.map((viewer) => crawl(db, viewer, paths)));
  run(db, actors.eastBanker, 'deal.create', {
    companyId,
    pipelineId: pipelineId(db, 'cards'),
    product: 'merchant_processing',
    name: 'East terminals',
    requestedAmountCents: 987_654_00,
  });
  const after = await Promise.all(viewers.map((viewer) => crawl(db, viewer, paths)));
  assert.deepEqual(stable(after), stable(before));
  const east = await crawl(db, actors.eastBanker, [`/companies/${companyId}`]);
  assert.match(east[`/companies/${companyId}`]?.text ?? '', /East terminals|Merchant processing/);
});

test("another team's relationship cannot be named on a new product deal", () => {
  const { db, actors, companyId } = buildTeams();
  const east = run(db, actors.eastBanker, 'deal.startRelationship', { companyId });
  // Both teams keep their own relationship with the shared company.
  run(db, actors.northBanker, 'deal.startRelationship', { companyId });
  const link = () =>
    run(db, actors.northBanker, 'deal.create', {
      companyId,
      pipelineId: pipelineId(db, 'deposits'),
      product: 'deposits',
      relationshipDealId: east.id,
    });
  assert.throws(link, (error: Error) => /not found/i.test(error.message));
});
