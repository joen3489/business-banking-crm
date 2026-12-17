import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import { addCompany, addContact, dealRow, pipelineId } from './deal-helpers.ts';
import { BANKER, MANAGER, freshDatabase, run } from './helpers.ts';
import { crawl } from './sight-harness.ts';
import { startClient } from './sight-client.ts';

function relationshipOf(db: DatabaseSync, companyId: string, name: string): string {
  return run(db, BANKER, 'deal.startRelationship', { companyId, name }).id;
}

function productDeal(
  db: DatabaseSync,
  companyId: string,
  name: string,
  dollars: number,
  relationshipDealId?: string,
): string {
  return run(db, BANKER, 'deal.create', {
    companyId,
    pipelineId: pipelineId(db, 'deposits'),
    product: 'deposits',
    name,
    requestedAmountCents: dollars * 100,
    relationshipDealId,
  }).id;
}

function textAt(pages: Record<string, { text: string }>, path: string): string {
  return pages[path]?.text ?? '';
}

test('"Add a product deal" saves the link and lands back on the relationship with a notice', async () => {
  const db = freshDatabase();
  const companyId = addCompany(db, 'Return Trip Co');
  const relationship = relationshipOf(db, companyId, 'Return Trip relationship');
  const client = await startClient(db);
  try {
    const saved = await client.post(BANKER, '/deals', {
      companyId,
      pipelineId: pipelineId(db, 'deposits'),
      product: 'deposits',
      name: 'Return Trip deposits',
      relationshipDealId: relationship,
    });
    assert.equal(saved.status, 303);
    assert.equal(saved.location, `/deals/${relationship}?saved=productdeal`);
    const landed = await client.get(BANKER, saved.location ?? '');
    assert.match(landed.text, /Saved\. Product deal added to this relationship\./);
    assert.match(landed.text, /Return Trip deposits/);
    const form = await client.get(
      BANKER,
      `/deals/new?companyId=${companyId}&relationshipDealId=${relationship}`,
    );
    assert.match(form.text, new RegExp(`name="relationshipDealId" value="${relationship}"`));
  } finally {
    client.close();
  }
  const row = db.prepare("SELECT relationship_deal_id FROM deals WHERE product = 'deposits'").get();
  assert.deepEqual({ ...row }, { relationship_deal_id: relationship });
});

test('deal lists, My pipeline and Today count product deals; relationships sit apart', async () => {
  const db = freshDatabase();
  const companyId = addCompany(db, 'Counting Co');
  relationshipOf(db, companyId, 'Counting relationship');
  productDeal(db, companyId, 'Counting deposits', 5_000);
  const paths = ['/deals', '/deals?kind=relationship', '/deals?kind=all', '/pipeline', '/'];
  const pages = await crawl(db, BANKER, paths);
  // Rows link the deal name; the name search's suggestion list names every deal.
  const row = (name: string) => new RegExp(`>${name}</a`);
  assert.match(textAt(pages, '/deals'), row('Counting deposits'));
  assert.doesNotMatch(textAt(pages, '/deals'), row('Counting relationship'));
  assert.match(textAt(pages, '/deals?kind=relationship'), row('Counting relationship'));
  assert.doesNotMatch(textAt(pages, '/deals?kind=relationship'), row('Counting deposits'));
  assert.match(textAt(pages, '/deals?kind=all'), row('Counting relationship'));
  assert.match(textAt(pages, '/deals?kind=all'), row('Counting deposits'));
  const mine = textAt(pages, '/pipeline');
  assert.match(mine, /Relationships \(1\)/);
  assert.match(mine, /Counting relationship/);
  const today = textAt(pages, '/');
  // The Open deals tile counts the product deal only: 1, $5K.
  assert.match(
    today,
    />Open deals<\/a[\s\S]*?<div class="value">1<\/div>\s*<div class="note">\$5K</,
  );
});

test('a relationship column counts each product deal once', async () => {
  const db = freshDatabase();
  const companyId = addCompany(db, 'Column Co');
  const first = relationshipOf(db, companyId, 'Column first');
  const second = relationshipOf(db, companyId, 'Column second');
  db.prepare("UPDATE deals SET created_at = '2026-01-01T00:00:00.000Z' WHERE id = ?").run(first);
  productDeal(db, companyId, 'Column shared', 1_000);
  productDeal(db, companyId, 'Column linked', 20_000, second);
  const board = '/boards/relationships?owner=';
  const text = textAt(await crawl(db, BANKER, [board]), board);
  // The unlinked deal counts on the oldest relationship in the column only; the linked one on its own.
  assert.match(text, /2 relationships · \$21,000/);
  assert.match(text, /Open product deals/);
  assert.match(text, /1 product · \$1K open/);
  assert.match(text, /1 product · \$20K open/);
});

test('merging two companies keeps every relationship open and the preview lists them', async () => {
  const db = freshDatabase();
  const kept = addCompany(db, 'Kept Merge Co');
  const gone = addCompany(db, 'Gone Merge Co');
  const keptRelationship = relationshipOf(db, kept, 'Kept relationship');
  const goneRelationship = relationshipOf(db, gone, 'Gone relationship');
  const preview = `/companies/${gone}/merge?into=${kept}`;
  const text = textAt(await crawl(db, MANAGER, [preview]), preview);
  assert.match(text, /These relationships all stay open on the kept company/);
  assert.match(text, /Kept relationship/);
  assert.match(text, /Gone relationship/);
  run(db, MANAGER, 'company.merge', { survivorId: kept, loserId: gone }, 1);
  for (const id of [keptRelationship, goneRelationship]) {
    assert.equal(dealRow(db, id).status, 'open');
    assert.equal(dealRow(db, id).company_id, kept);
  }
});

test('a person can be on several relationships and their page lists them apart from product deals', async () => {
  const db = freshDatabase();
  const first = addCompany(db, 'People One Co');
  const second = addCompany(db, 'People Two Co');
  const contactId = addContact(db, 'Robin Shared');
  const relationships = [
    relationshipOf(db, first, 'People One relationship'),
    relationshipOf(db, first, 'People One treasury'),
    relationshipOf(db, second, 'People Two relationship'),
  ];
  for (const dealId of relationships) {
    run(db, BANKER, 'dealContact.add', { dealId, contactId, role: 'decision_maker' });
  }
  const product = productDeal(db, first, 'People One deposits', 300);
  run(db, BANKER, 'dealContact.add', { dealId: product, contactId, role: 'influencer' });
  const path = `/contacts/${contactId}`;
  const text = textAt(await crawl(db, BANKER, [path]), path);
  assert.match(text, /Relationships \(3\)/);
  assert.match(text, /Product deals \(1\)/);
  for (const name of [
    'People One relationship',
    'People One treasury',
    'People Two relationship',
  ]) {
    assert.match(text, new RegExp(name));
  }
});
