import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import { sightOf } from '../src/auth/sight.ts';
import { openDatabase } from '../src/db/connection.ts';
import { migrate } from '../src/db/migrate.ts';
import { seedDemo } from '../src/demo/seed.ts';
import { AppError } from '../src/errors.ts';
import { basketOf } from '../src/http/pages/share-of-basket.ts';
import { forecastDeals } from '../src/reports/forecast-data.ts';
import { addCompany, dealRow, pipelineId, stageId } from './deal-helpers.ts';
import { ADMIN, BANKER, MANAGER, freshDatabase, run, statusOf } from './helpers.ts';
import { crawl } from './sight-harness.ts';

function messageOf(action: () => unknown): string {
  try {
    action();
  } catch (error) {
    return error instanceof AppError ? error.message : String(error);
  }
  return '';
}

function textOf(pages: Record<string, { text: string }>, path: string): string {
  return pages[path]?.text ?? '';
}

function productDeal(db: DatabaseSync, companyId: string, product: string, dollars: number) {
  const pipeline = product === 'term_loan' ? 'commercial' : 'deposits';
  return run(db, BANKER, 'deal.create', {
    companyId,
    pipelineId: pipelineId(db, pipeline),
    product,
    requestedAmountCents: dollars * 100,
    expectedCloseOn: '2026-12-20',
  });
}

function start(db: DatabaseSync, companyId: string, sizeDollars: number | null = null) {
  return run(db, BANKER, 'deal.startRelationship', {
    companyId,
    estimatedSizeCents: sizeDollars === null ? null : sizeDollars * 100,
  });
}

test('a relationship deal starts on Target with no product and keeps its estimate apart', () => {
  const db = freshDatabase();
  const companyId = addCompany(db, 'Harbor Nets LLC');
  const started = start(db, companyId, 2_000_000);
  const row = dealRow(db, started.id);
  const relationships = pipelineId(db, 'relationships');
  assert.equal(row.pipeline_id, relationships);
  assert.equal(row.stage_id, stageId(db, relationships, 'target'));
  assert.equal(row.product, '');
  assert.equal(row.amount_cents, null);
  assert.equal(row.relationship_size_cents, 2_000_000_00);
  assert.equal(row.name, 'Harbor Nets LLC relationship');
  run(db, BANKER, 'deal.update', { id: started.id, name: 'Harbor', amountCents: 300 }, 1);
  assert.equal(dealRow(db, started.id).relationship_size_cents, 300);
  assert.equal(dealRow(db, started.id).amount_cents, null);
});

test('a company can hold several open relationships, each named', () => {
  const db = freshDatabase();
  const companyId = addCompany(db, 'Harbor Nets LLC');
  const first = start(db, companyId);
  const second = run(db, BANKER, 'deal.startRelationship', {
    companyId,
    name: 'Harbor Nets treasury',
  });
  assert.equal(dealRow(db, first.id).name, 'Harbor Nets LLC relationship');
  assert.equal(dealRow(db, second.id).name, 'Harbor Nets treasury');
  run(db, BANKER, 'deal.lose', { id: first.id, lostReason: 'other' }, 1);
  const target = stageId(db, pipelineId(db, 'relationships'), 'target');
  run(db, MANAGER, 'deal.reopen', { id: first.id, stageId: target }, 2);
  assert.equal(dealRow(db, first.id).status, 'open');
  // A second relationship pipeline starts with Target, Banking with us and Not now.
  const other = run(db, MANAGER, 'pipeline.create', {
    name: 'Treasury prospects',
    kind: 'relationship',
  });
  const stages = db
    .prepare('SELECT key FROM pipeline_stages WHERE pipeline_id = ? ORDER BY position')
    .all(other.id) as { key: string }[];
  assert.deepEqual(
    stages.map((stage) => stage.key),
    ['target', 'banking_with_us', 'not_now'],
  );
  run(db, BANKER, 'deal.startRelationship', { companyId, pipelineId: other.id });
});

test('a product deal added from a relationship names it and lands back on it', async () => {
  const db = freshDatabase();
  const companyId = addCompany(db, 'Two Rel Co');
  const otherCompany = addCompany(db, 'Elsewhere Co');
  const first = start(db, companyId);
  const second = run(db, BANKER, 'deal.startRelationship', { companyId, name: 'Two Rel treasury' });
  const added = run(db, BANKER, 'deal.create', {
    companyId,
    pipelineId: pipelineId(db, 'deposits'),
    product: 'deposits',
    relationshipDealId: second.id,
  });
  assert.equal(dealRow(db, added.id).relationship_deal_id, second.id);
  const wrong = () =>
    run(db, BANKER, 'deal.create', {
      companyId: otherCompany,
      pipelineId: pipelineId(db, 'deposits'),
      product: 'deposits',
      relationshipDealId: second.id,
    });
  assert.match(messageOf(wrong), /relationship of the same company/);
  const company = `/companies/${companyId}`;
  const form = `/deals/new?companyId=${companyId}&relationshipDealId=${second.id}`;
  const pages = await crawl(db, BANKER, [`/deals/${added.id}`, company, form]);
  const dealPage = textOf(pages, `/deals/${added.id}`);
  assert.match(dealPage, /Part of the relationship: Two Rel treasury \(Target\)/);
  const line = /<p class="relationship-line">[\s\S]*?<\/p>/.exec(dealPage)?.[0] ?? '';
  assert.doesNotMatch(line, /Two Rel Co relationship/);
  const companyPage = textOf(pages, company);
  assert.ok(companyPage.includes(`href="/deals/${first.id}"`));
  assert.ok(companyPage.includes(`href="/deals/${second.id}"`));
  assert.match(companyPage, /Relationships:<\/strong>/);
  assert.match(companyPage, /Start relationship/);
  assert.match(textOf(pages, form), new RegExp(`name="relationshipDealId" value="${second.id}"`));
});

test('relationship pipelines take no products and no product-only stage rules', () => {
  const db = freshDatabase();
  const companyId = addCompany(db);
  const relationships = pipelineId(db, 'relationships');
  const create = () =>
    run(db, BANKER, 'deal.create', { companyId, pipelineId: relationships, product: 'term_loan' });
  assert.match(messageOf(create), /relationship pipeline has no products/);
  const product = () =>
    run(db, MANAGER, 'product.create', {
      label: 'Relationship fee',
      family: 'other',
      pipelineId: relationships,
      amountMeaning: 'annual_fees',
      isLending: false,
    });
  assert.equal(statusOf(product), 400);
  const discovery = stageId(db, relationships, 'discovery');
  const rate = () =>
    run(db, MANAGER, 'pipeline.setStageRule', { stageId: discovery, field: 'rate' });
  assert.match(messageOf(rate), /Rate belongs to a product deal/);
  const limited = () =>
    run(db, MANAGER, 'pipeline.setStageRule', {
      stageId: discovery,
      field: 'next_step',
      products: ['term_loan'],
    });
  assert.match(messageOf(limited), /applies to every deal/);
  run(db, MANAGER, 'pipeline.setStageRule', { stageId: discovery, field: 'next_step' });
  const started = start(db, companyId);
  const move = () => run(db, BANKER, 'deal.move', { id: started.id, stageId: discovery }, 1);
  assert.match(messageOf(move), /Before Discovery, fill in: Next step/);
});

test('the basket counts open product deals only, and a won relationship needs no amount', () => {
  const db = freshDatabase();
  const companyId = addCompany(db);
  const loan = productDeal(db, companyId, 'term_loan', 1_000_000);
  productDeal(db, companyId, 'deposits', 500_000);
  const relationship = start(db, companyId, 9_000_000);
  const basket = basketOf(db, sightOf(db, BANKER), companyId, '2026-12-16');
  assert.equal(basket.deals.length, 2);
  assert.equal(basket.openCents, 1_500_000_00);
  assert.ok(basket.deals.some((deal) => deal.id === loan.id));
  assert.ok(!basket.undiscussed.some(([family]) => family === 'deposits'));
  assert.ok(basket.undiscussed.some(([family]) => family === 'cards'));
  run(db, BANKER, 'deal.win', { id: relationship.id, closedOn: '2026-12-10' }, 1);
  assert.equal(dealRow(db, relationship.id).closed_amount_cents, null);
});

test('the forecast never counts a relationship deal, even a won one', () => {
  const db = freshDatabase();
  const companyId = addCompany(db);
  productDeal(db, companyId, 'term_loan', 100_000);
  const relationship = start(db, companyId, 5_000_000);
  run(
    db,
    BANKER,
    'deal.update',
    {
      id: relationship.id,
      name: 'Rel',
      amountCents: 5_000_000_00,
      expectedCloseOn: '2026-12-20',
    },
    1,
  );
  run(
    db,
    BANKER,
    'deal.win',
    { id: relationship.id, closedAmountCents: 7_00, closedOn: '2026-12-10' },
    2,
  );
  const deals = forecastDeals(db, sightOf(db, ADMIN), '');
  assert.deepEqual(
    deals.map((deal) => deal.amount_cents),
    [100_000_00],
  );
});

test('a company shows its pipelines as links and the deals link both ways', async () => {
  const db = freshDatabase();
  const companyId = addCompany(db, 'Saltmarsh Test Co');
  const loan = productDeal(db, companyId, 'term_loan', 1_000_000);
  const company = `/companies/${companyId}`;
  const before = await crawl(db, BANKER, [company]);
  assert.match(textOf(before, company), /Start relationship/);
  const relationship = start(db, companyId);
  const pages = await crawl(db, BANKER, [
    company,
    `/deals/${relationship.id}`,
    `/deals/${loan.id}`,
    '/boards/relationships',
    '/reports/relationships',
    '/reports/pipeline?owner=',
    `/deals/new?companyId=${companyId}&family=deposits`,
  ]);
  const companyPage = textOf(pages, company);
  assert.match(companyPage, /Relationships:<\/span> Target · Saltmarsh Test Co relationship/);
  assert.match(companyPage, /Commercial lending:<\/span> Lead/);
  assert.match(companyPage, /Share of basket/);
  assert.match(companyPage, /Not yet discussed/);
  const relationshipPage = textOf(pages, `/deals/${relationship.id}`);
  assert.ok(relationshipPage.includes(`href="/deals/${loan.id}"`));
  assert.match(relationshipPage, /Add a product deal/);
  const loanPage = textOf(pages, `/deals/${loan.id}`);
  assert.match(loanPage, /Part of the relationship: Saltmarsh Test Co relationship \(Target\)/);
  assert.ok(loanPage.includes(`href="/deals/${relationship.id}"`));
  assert.match(textOf(pages, '/boards/relationships'), /1 product · \$1M open/);
  assert.doesNotMatch(textOf(pages, '/reports/pipeline?owner='), /Banking with us|>Target</);
  assert.match(textOf(pages, '/reports/relationships'), /Saltmarsh Test Co/);
  const newDeal = textOf(pages, `/deals/new?companyId=${companyId}&family=deposits`);
  assert.match(newDeal, /<option value="deposits" selected/);
});

test('the demo puts Saltmarsh Seafood Co on seven pipeline lines: two relationships and five products', () => {
  const db = openDatabase(':memory:');
  migrate(db);
  seedDemo(db, '2026-12-10');
  const rows = db
    .prepare(
      `SELECT d.product FROM deals d JOIN companies c ON c.id = d.company_id
       WHERE c.legal_name = 'Saltmarsh Seafood Co' AND d.status = 'open' ORDER BY d.product`,
    )
    .all() as { product: string }[];
  assert.deepEqual(
    rows.map((row) => row.product),
    [
      '',
      '',
      'business_credit_card',
      'deposits',
      'line_of_credit',
      'payroll_services',
      'treasury_management',
    ],
  );
  const linked = db
    .prepare(
      `SELECT r.name FROM deals d JOIN deals r ON r.id = d.relationship_deal_id
       WHERE d.product = 'payroll_services' AND d.status = 'open'`,
    )
    .all() as { name: string }[];
  assert.deepEqual(
    linked.map((row) => row.name),
    ['Saltmarsh Seafood treasury and payroll'],
  );
});
