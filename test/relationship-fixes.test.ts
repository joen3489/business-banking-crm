import assert from 'node:assert/strict';
import { test } from 'node:test';
import { configuredToday } from '../src/dates.ts';
import { close, get, post, signIn, start } from './files-harness.ts';
import { ADMIN, BANKER, MANAGER, freshDatabase, run, statusOf } from './helpers.ts';

type Db = ReturnType<typeof freshDatabase>;
type Made = { dealId: string | null; companyId: string; contactId: string };

function pipelineId(db: Db): string {
  return (db.prepare('SELECT id FROM pipelines ORDER BY position LIMIT 1').get() as { id: string })
    .id;
}

function create(db: Db, input: Record<string, unknown>, actor = BANKER): Made {
  return run(db, actor, 'relationship.create', input) as unknown as Made;
}

const owner = { firstName: 'Ana', lastName: 'Vega', companyRole: 'owner' };

/** A CPA who already works at a firm of their own. */
function cpaAtOwnFirm(db: Db) {
  const firm = run(db, BANKER, 'company.create', { legalName: 'Lindqvist and Co CPAs' });
  const cpa = run(db, BANKER, 'contact.create', {
    firstName: 'Beth',
    lastName: 'Lindqvist',
    companyId: firm.id,
    role: 'owner',
  });
  return { firmId: firm.id, cpaId: cpa.id };
}

function thanksTasks(db: Db) {
  return db.prepare("SELECT * FROM tasks WHERE type = 'referral_thanks'").all();
}

test('a CPA picked as second person joins the deal, not the client company', () => {
  const db = freshDatabase();
  const { firmId, cpaId } = cpaAtOwnFirm(db);
  const made = create(db, {
    company: { legalName: 'Harbor Light Veterinary' },
    primary: owner,
    second: { contactId: cpaId, dealRole: 'referrer' },
    deal: { pipelineId: pipelineId(db), product: 'term_loan' },
  });
  const people = db
    .prepare('SELECT contact_id FROM company_contacts WHERE company_id = ? AND ended_on IS NULL')
    .all(made.companyId);
  assert.equal(people.length, 1);
  assert.notEqual(people[0]?.contact_id, cpaId);
  const own = db
    .prepare('SELECT role FROM company_contacts WHERE company_id = ? AND contact_id = ?')
    .all(firmId, cpaId);
  assert.deepEqual(
    own.map((row) => row.role),
    ['owner'],
  );
  const onDeal = db
    .prepare('SELECT role FROM deal_contacts WHERE deal_id = ? AND contact_id = ?')
    .all(made.dealId, cpaId);
  assert.deepEqual(
    onDeal.map((row) => row.role),
    ['referrer'],
  );
});

test('a referral source set on New relationship is recorded with a thank-you task that day', () => {
  const db = freshDatabase();
  const { cpaId } = cpaAtOwnFirm(db);
  const source = run(db, BANKER, 'referralSource.create', { kind: 'cpa', contactId: cpaId });
  const made = create(db, {
    company: { legalName: 'Harbor Light Veterinary' },
    primary: owner,
    deal: { pipelineId: pipelineId(db), product: 'term_loan' },
    referralSourceId: source.id,
  });
  const deal = db
    .prepare('SELECT referral_source_id, referred_on FROM deals WHERE id = ?')
    .get(made.dealId);
  assert.equal(deal?.referral_source_id, source.id);
  assert.equal(deal?.referred_on, configuredToday());
  const [task, ...rest] = thanksTasks(db);
  assert.equal(rest.length, 0);
  assert.equal(task?.title, 'Thank Beth Lindqvist for referring Harbor Light Veterinary');
  assert.equal(task?.due_on, configuredToday());
  assert.equal(task?.owner_id, BANKER.id);
  const company = db
    .prepare('SELECT first_referral_source_id FROM companies WHERE id = ?')
    .get(made.companyId);
  assert.equal(company?.first_referral_source_id, source.id);
  run(db, BANKER, 'deal.win', { id: made.dealId!, closedAmountCents: 100 }, 3);
  assert.equal(thanksTasks(db).length, 1);
});

test('recording the same referral twice opens one thank-you task, and a new source renames it', () => {
  const db = freshDatabase();
  const first = run(db, BANKER, 'referralSource.create', { kind: 'cpa', name: 'Lee CPA' });
  const second = run(db, BANKER, 'referralSource.create', { kind: 'attorney', name: 'Kim Law' });
  const made = create(db, {
    company: { legalName: 'Vega Bakery' },
    primary: owner,
    deal: { pipelineId: pipelineId(db), product: 'term_loan' },
  });
  const version = () =>
    (db.prepare('SELECT version FROM deals WHERE id = ?').get(made.dealId) as { version: number })
      .version;
  run(db, BANKER, 'deal.setReferral', { id: made.dealId!, referralSourceId: first.id }, version());
  run(db, BANKER, 'deal.setReferral', { id: made.dealId!, referralSourceId: first.id }, version());
  assert.equal(thanksTasks(db).length, 1);
  run(db, BANKER, 'deal.setReferral', { id: made.dealId!, referralSourceId: second.id }, version());
  const [task, ...rest] = thanksTasks(db);
  assert.equal(rest.length, 0);
  assert.equal(task?.title, 'Thank Kim Law for referring Vega Bakery');
});

test('a website referral opens no thank-you task, and a referral needs a deal', () => {
  const db = freshDatabase();
  const site = run(db, BANKER, 'referralSource.create', { kind: 'website', name: 'Our site' });
  create(db, {
    company: { legalName: 'Vega Bakery' },
    primary: owner,
    deal: { pipelineId: pipelineId(db), product: 'term_loan' },
    referralSourceId: site.id,
  });
  assert.equal(thanksTasks(db).length, 0);
  const noDeal = { company: { legalName: 'Other Co' }, primary: owner, referralSourceId: site.id };
  assert.equal(
    statusOf(() => create(db, noDeal)),
    400,
  );
  assert.equal(
    db.prepare("SELECT 1 FROM companies WHERE legal_name = 'Other Co'").get(),
    undefined,
  );
});

test('the person who creates the relationship manages the new company', () => {
  const db = freshDatabase();
  for (const actor of [BANKER, MANAGER, ADMIN]) {
    const made = create(db, { company: { legalName: `Co of ${actor.id}` }, primary: owner }, actor);
    const row = db.prepare('SELECT owner_id FROM companies WHERE id = ?').get(made.companyId);
    assert.equal(row?.owner_id, actor.id);
  }
  const existing = run(db, BANKER, 'company.create', { legalName: 'Old Co' });
  create(db, { companyId: existing.id, primary: owner }, MANAGER);
  const kept = db.prepare('SELECT owner_id FROM companies WHERE id = ?').get(existing.id);
  assert.equal(kept?.owner_id, BANKER.id);
});

test('the New relationship form offers a referral source and no default company role for the second person', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  const text = await (await get(harness, priya, '/relationships/new')).text();
  assert.match(text, /name="referralSourceId"/);
  const select = (name: string) =>
    new RegExp(`<select name="${name}"[^>]*>([\\s\\S]*?)</select>`).exec(text)?.[1] ?? '';
  assert.doesNotMatch(select('secondCompanyRole'), /selected/);
  assert.match(select('primaryCompanyRole'), /value="owner"\s+selected/);
  const cpa = harness.db
    .prepare(
      `SELECT c.id FROM contacts c JOIN company_contacts m ON m.contact_id = c.id
       WHERE m.ended_on IS NULL LIMIT 1`,
    )
    .get() as { id: string };
  const created = await post(harness, priya, '/relationships', {
    companyLegalName: 'Harbor Light Veterinary',
    primaryFirstName: 'Mia',
    primaryLastName: 'Cho',
    secondContactId: cpa.id,
    secondDealRole: 'referrer',
    dealPipelineId: (harness.db.prepare('SELECT id FROM pipelines LIMIT 1').get() as { id: string })
      .id,
    dealProduct: 'term_loan',
  });
  assert.equal(created.status, 303);
  const company = harness.db
    .prepare("SELECT id FROM companies WHERE legal_name = 'Harbor Light Veterinary'")
    .get() as { id: string };
  const linked = harness.db
    .prepare('SELECT 1 FROM company_contacts WHERE company_id = ? AND contact_id = ?')
    .get(company.id, cpa.id);
  assert.equal(linked, undefined);
  await close(harness);
});
