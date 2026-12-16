import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ADMIN, BANKER, run } from './helpers.ts';
import { addCompany, pipelineId } from './deal-helpers.ts';
import { buildTeams, crawl } from './sight-harness.ts';

const LABEL = 'Guaranty share';

function addSbaField(db: ReturnType<typeof buildTeams>['db']): string {
  return run(db, ADMIN, 'customField.create', {
    object: 'deal',
    label: LABEL,
    kind: 'number',
    required: true,
    products: ['sba_7a', 'sba_504'],
  }).id;
}

test('a Deposits deal never shows or requires a field limited to SBA products', async () => {
  const fixture = buildTeams();
  const { db } = fixture;
  addSbaField(db);
  const deposits = `/deals/new?pipeline=${pipelineId(db, 'deposits')}&product=deposits`;
  const sba = `/deals/new?pipeline=${pipelineId(db, 'sba')}&product=sba_7a`;
  const pages = await crawl(db, fixture.actors.northBanker, [deposits, sba]);
  assert.equal(pages[deposits]?.status, 200);
  assert.doesNotMatch(pages[deposits]!.text, new RegExp(LABEL));
  assert.match(
    pages[sba]!.text,
    new RegExp(`${LABEL} \\(SBA 7\\(a\\), SBA 504 only\\) \\(required\\)`),
  );
  const created = run(db, BANKER, 'deal.create', {
    companyId: addCompany(db, 'Deposit Co'),
    pipelineId: pipelineId(db, 'deposits'),
    product: 'deposits',
    name: 'Operating account',
    custom: [],
  });
  assert.ok(created.id, 'created without the SBA field');
  const edit = `/deals/${created.id}`;
  const page = (await crawl(db, BANKER, [edit]))[edit]!.text;
  assert.doesNotMatch(page, new RegExp(LABEL));
});

test('Missing required fields lists a scoped field only on deals of its products', async () => {
  const fixture = buildTeams();
  const { db, deals } = fixture;
  addSbaField(db);
  const sbaPipeline = pipelineId(db, 'sba');
  const lead = db
    .prepare("SELECT id FROM pipeline_stages WHERE pipeline_id = ? AND key = 'lead'")
    .get(sbaPipeline) as { id: string };
  db.prepare("UPDATE deals SET product = 'sba_7a', pipeline_id = ?, stage_id = ? WHERE id = ?").run(
    sbaPipeline,
    lead.id,
    deals.south,
  );
  const path = '/reports/missing-fields';
  const page = (await crawl(db, ADMIN, [path]))[path]!.text;
  assert.match(page, /South deal/);
  assert.doesNotMatch(page, /North deal/);
  assert.doesNotMatch(page, /East deal/);
});
