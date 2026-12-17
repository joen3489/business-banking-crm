import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sightOf } from '../src/auth/sight.ts';
import { exposureOf } from '../src/http/pages/exposure-data.ts';
import { bookLoan, exposureWorld } from './exposure-world.ts';
import { run, statusOf } from './helpers.ts';
import { crawl, unguardedSql } from './sight-harness.ts';

test('total exposure sums booked loans at our share, lending pipeline and guaranties', () => {
  const { db, actors, companyId, other, sold } = exposureWorld();
  const exposure = exposureOf(db, sightOf(db, actors.northBanker), companyId);
  assert.equal(exposure.bookedCents, 1_000_000 + 1_000_000 + 500_000);
  assert.equal(exposure.pipelineCents, 400_000);
  assert.equal(exposure.guarantyCents, 300_000);
  assert.equal(exposure.totalCents, 3_200_000);
  const shared = exposure.lines.find((line) => line.companyId === other);
  assert.equal(shared?.relation, 'Shares guarantor: Gina Guarantor');
  const participation = exposure.lines.find((line) => line.href === `/loans/${sold}`);
  assert.equal(participation?.relation, 'Affiliate');
  assert.equal(participation?.note, 'Participation sold, our share 50.00%');
  const guaranty = exposure.lines.find((line) => line.kind === 'guaranty');
  assert.match(guaranty?.label ?? '', /Loan OUT-1 to Outside Co/);
  assert.match(guaranty?.note ?? '', /Guaranteed by Affiliate Holdings, limited to \$3,000\.00/);
  assert.equal(exposure.hidden, true);
});

test('hidden exposure is counted nowhere and never named; only a notice says some exists', async () => {
  const { db, actors, companyId, admin } = exposureWorld();
  const paths = [`/companies/${companyId}`, `/companies/${companyId}/prep`];
  const statements = await unguardedSql(db, () => crawl(db, actors.northBanker, paths));
  assert.deepEqual(statements, []);
  const pages = await crawl(db, actors.northBanker, paths);
  for (const path of paths) {
    const text = pages[path]?.text ?? '';
    assert.match(text, /Total exposure/, path);
    assert.match(text, /\$32,000(?!\.)/, path);
    assert.match(text, /Some related exposure is not visible to you\./, path);
    assert.doesNotMatch(text, /EASTLOAN|East deal|\$70,000|\$9,990/, path);
  }
  const whole = exposureOf(db, sightOf(db, admin), companyId);
  assert.equal(whole.hidden, false);
  assert.equal(whole.totalCents, 3_200_000 + 999_000 + 7_000_000);
  const adminPage = await crawl(db, admin, [`/companies/${companyId}`]);
  assert.doesNotMatch(adminPage[`/companies/${companyId}`]?.text ?? '', /not visible to you/);
});

test('a hidden loan sharing a guarantor raises the notice without naming its borrower', () => {
  const world = exposureWorld();
  const { db, actors, outside, affiliate } = world;
  const north = sightOf(db, actors.northBanker);
  assert.equal(exposureOf(db, north, outside).hidden, false);
  const walled = run(db, actors.eastBanker, 'company.create', { legalName: 'Walled Borrower' });
  const loanId = bookLoan(world, walled.id, 123_400, 'EASTLOAN-2', actors.eastBanker);
  run(db, actors.eastBanker, 'loanGuarantor.add', {
    loanId,
    companyId: affiliate,
    guarantee: 'unlimited',
  });
  const exposure = exposureOf(db, north, outside);
  assert.equal(exposure.hidden, true);
  assert.equal(exposure.totalCents, 800_000);
  assert.equal(
    exposure.lines.some((line) => line.companyName === 'Walled Borrower'),
    false,
  );
});

test('a participation needs our share between 0% and 100%', () => {
  const { db, actors, companyId } = exposureWorld();
  const create = (share: number | null) =>
    statusOf(() =>
      run(db, actors.northBanker, 'loan.create', {
        borrowerCompanyId: companyId,
        product: 'term_loan',
        originalAmountCents: 100,
        status: 'booked',
        participation: 'bought',
        participationShareBasisPoints: share,
      }),
    );
  assert.equal(create(null), 400);
  assert.equal(create(10_000), 400);
  assert.equal(create(2500), 0);
});

test('the loan page shows the participation and the collateral type', async () => {
  const { db, actors, sold } = exposureWorld();
  const pages = await crawl(db, actors.northBanker, [`/loans/${sold}`]);
  const text = pages[`/loans/${sold}`]?.text ?? '';
  assert.match(text, /Participation sold, our share 50\.00%/);
  assert.match(text, /Collateral type<\/dt>\s*<dd>Equipment/);
  assert.match(text, /name="participationSharePercent"[^>]*value="50\.00"/);
});

test('a deal keeps a collateral type in its loan terms', async () => {
  const { db, actors, deals } = exposureWorld();
  const input = { id: deals.north, name: 'North deal', product: 'term_loan' };
  run(db, actors.northBanker, 'deal.update', { ...input, collateralType: 'vehicles' }, 1);
  const stored = db.prepare('SELECT collateral_type FROM deals WHERE id = ?').get(deals.north);
  assert.equal((stored as { collateral_type: string }).collateral_type, 'vehicles');
  const refused = { ...input, collateralType: 'gold bars' };
  assert.equal(
    statusOf(() => run(db, actors.northBanker, 'deal.update', refused, 2)),
    400,
  );
  const pages = await crawl(db, actors.northBanker, [`/deals/${deals.north}`]);
  assert.match(pages[`/deals/${deals.north}`]?.text ?? '', /Collateral type<\/dt>\s*<dd>Vehicles/);
});

test('a relationship deal is never lending pipeline', () => {
  const { db, actors, companyId } = exposureWorld();
  const before = exposureOf(db, sightOf(db, actors.northBanker), companyId);
  run(db, actors.northBanker, 'deal.startRelationship', {
    companyId,
    estimatedSizeCents: 500_000_000,
  });
  const after = exposureOf(db, sightOf(db, actors.northBanker), companyId);
  assert.equal(after.pipelineCents, before.pipelineCents);
  assert.equal(after.lines.length, before.lines.length);
});

test('a pipeline that hides loan terms hides the collateral type too', async () => {
  const { db, actors, deals, admin } = exposureWorld();
  const row = db
    .prepare(
      'SELECT p.id, p.version FROM deals d JOIN pipelines p ON p.id = d.pipeline_id WHERE d.id = ?',
    )
    .get(deals.north) as { id: string; version: number };
  run(db, admin, 'pipeline.hideFields', { id: row.id, hidden: ['loan_terms'] }, row.version);
  const input = { id: deals.north, name: 'North deal', product: 'term_loan' };
  run(db, actors.northBanker, 'deal.update', { ...input, collateralType: 'vehicles' }, 1);
  const pages = await crawl(db, actors.northBanker, [`/deals/${deals.north}`]);
  const text = pages[`/deals/${deals.north}`]?.text ?? '';
  // The Changes panel may still name the edit; the summary and the edit form do not show the field.
  assert.doesNotMatch(text, /<dt>Collateral type<\/dt>/);
  assert.doesNotMatch(text, /name="collateralType"/);
});
