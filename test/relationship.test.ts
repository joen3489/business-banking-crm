import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { ANALYST, BANKER, freshDatabase, run, statusOf } from './helpers.ts';
import { close, get, post, signIn, start } from './files-harness.ts';

type Db = ReturnType<typeof freshDatabase>;
type Made = { dealId: string | null; companyId: string; contactId: string; id: string };

function pipelineId(db: Db): string {
  return (db.prepare('SELECT id FROM pipelines ORDER BY position LIMIT 1').get() as { id: string })
    .id;
}

const primary = {
  firstName: 'Ana',
  lastName: 'Vega',
  email: 'ana@vega.example',
  companyRole: 'owner',
};

function create(db: Db, input: Record<string, unknown>, actor = BANKER): Made {
  return run(db, actor, 'relationship.create', input) as unknown as Made;
}

test('relationship.create makes the company, people and deal, each audited', () => {
  const db = freshDatabase();
  const made = create(db, {
    company: { legalName: 'Vega Bakery LLC' },
    primary: { ...primary, dealRole: 'borrower_signer' },
    second: { firstName: 'Leo', lastName: 'Vega', dealRole: 'guarantor' },
    deal: { pipelineId: pipelineId(db), product: 'term_loan', requestedAmountCents: 5_000_000 },
  });
  const roles = db
    .prepare('SELECT role FROM deal_contacts WHERE deal_id = ? ORDER BY role')
    .all(made.dealId)
    .map((row) => row.role);
  assert.deepEqual(roles, ['borrower_signer', 'guarantor']);
  const deal = db
    .prepare('SELECT primary_contact_id, owner_id FROM deals WHERE id = ?')
    .get(made.dealId);
  assert.equal(deal?.primary_contact_id, made.contactId);
  assert.equal(deal?.owner_id, BANKER.id);
  const rows = db
    .prepare(
      `SELECT record_type, count(*) AS n FROM audit_log
       WHERE command = 'relationship.create' GROUP BY record_type`,
    )
    .all();
  const counts = Object.fromEntries(rows.map((row) => [row.record_type, row.n]));
  assert.equal(counts.company, 1);
  assert.equal(counts.contact, 2);
  assert.equal(counts.deal >= 1, true);
  assert.equal(counts.deal_contact, 2);
  const people = db
    .prepare('SELECT count(*) AS n FROM company_contacts WHERE company_id = ?')
    .get(made.companyId);
  assert.equal(people?.n, 2);
});

test('relationship.create without a deal stops at the company and runs the duplicate check', () => {
  const db = freshDatabase();
  const first = create(db, { company: { legalName: 'Vega Bakery LLC' }, primary });
  assert.equal(first.dealId, null);
  assert.equal(first.id, first.companyId);
  const person = { firstName: 'Zed', lastName: 'Quinn' };
  const again = { company: { legalName: 'Vega Bakery LLC' }, primary: person };
  assert.equal(
    statusOf(() => create(db, again)),
    409,
  );
  assert.equal(db.prepare('SELECT count(*) AS n FROM contacts').get()?.n, 1);
  const allowed = {
    company: { legalName: 'Vega Bakery LLC', confirmDuplicate: true },
    primary: person,
  };
  assert.equal(
    statusOf(() => create(db, allowed)),
    0,
  );
});

test('relationship.create takes existing records, rolls back on failure and refuses an analyst', () => {
  const db = freshDatabase();
  const company = run(db, BANKER, 'company.create', { legalName: 'Old Co' });
  const contact = run(db, BANKER, 'contact.create', { firstName: 'Old', lastName: 'Pal' });
  create(db, { companyId: company.id, primary: { contactId: contact.id, companyRole: 'cfo' } });
  const link = db.prepare('SELECT role FROM company_contacts WHERE contact_id = ?').get(contact.id);
  assert.equal(link?.role, 'cfo');
  const bad = {
    companyId: company.id,
    primary,
    deal: { pipelineId: randomUUID(), product: 'term_loan' },
  };
  assert.equal(
    statusOf(() => create(db, bad)),
    404,
  );
  assert.equal(db.prepare('SELECT count(*) AS n FROM contacts').get()?.n, 1);
  const input = { company: { legalName: 'Zed Co' }, primary };
  assert.equal(
    statusOf(() => create(db, input, ANALYST)),
    403,
  );
  const same = {
    companyId: company.id,
    primary: { contactId: contact.id },
    second: { contactId: contact.id },
  };
  assert.equal(
    statusOf(() => create(db, same)),
    400,
  );
});

test('the New relationship page creates everything and lands on the deal; analysts cannot open it', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  const page = await get(harness, priya, '/relationships/new');
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Create relationship/);
  assert.match(await (await get(harness, priya, '/')).text(), /href="\/relationships\/new"/);
  const created = await post(harness, priya, '/relationships', {
    companyLegalName: 'Harbor Light Dental',
    primaryFirstName: 'Mia',
    primaryLastName: 'Cho',
    primaryEmail: 'mia@harborlight.example',
    primaryCompanyRole: 'owner',
    primaryDealRole: 'decision_maker',
    secondFirstName: 'Sam',
    secondLastName: 'Cho',
    secondCompanyRole: 'officer',
    secondDealRole: 'guarantor',
    dealPipelineId: pipelineId(harness.db),
    dealProduct: 'equipment',
    dealRequestedAmountDollars: '125000',
  });
  assert.equal(created.status, 303);
  const location = created.headers.get('location') ?? '';
  assert.match(location, /^\/deals\//);
  assert.match(await (await get(harness, priya, location)).text(), /Harbor Light Dental/);
  const duplicate = await post(harness, priya, '/relationships', {
    companyLegalName: 'Harbor Light Dental',
    primaryFirstName: 'Another',
    primaryLastName: 'Person',
  });
  assert.equal(duplicate.status, 409);
  assert.match(await duplicate.text(), /Create anyway/);
  const lena = await signIn(harness, 'lena');
  assert.equal((await get(harness, lena, '/relationships/new')).status, 403);
  await close(harness);
});
