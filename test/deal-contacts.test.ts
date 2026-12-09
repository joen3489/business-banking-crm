import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import { addCompany, addContact, dealRow, pipelineId } from './deal-helpers.ts';
import { ANALYST, BANKER, count, freshDatabase, run, statusOf } from './helpers.ts';

function newDeal(db: DatabaseSync) {
  return run(db, BANKER, 'deal.create', {
    companyId: addCompany(db),
    pipelineId: pipelineId(db),
    product: 'term_loan',
  });
}

function roles(db: DatabaseSync, dealId: string, contactId: string): string[] {
  const rows = db
    .prepare('SELECT role FROM deal_contacts WHERE deal_id = ? AND contact_id = ? ORDER BY role')
    .all(dealId, contactId) as { role: string }[];
  return rows.map((row) => row.role);
}

test('dealContact.add links a contact with several roles and refuses an exact duplicate', () => {
  const db = freshDatabase();
  const deal = newDeal(db);
  const contact = addContact(db);
  const input = { dealId: deal.id, contactId: contact, role: 'guarantor' };
  assert.equal(
    statusOf(() => run(db, ANALYST, 'dealContact.add', input)),
    403,
  );
  run(db, BANKER, 'dealContact.add', input);
  run(db, BANKER, 'dealContact.add', { ...input, role: 'borrower_signer' });
  assert.deepEqual(roles(db, deal.id, contact), ['borrower_signer', 'guarantor']);
  assert.equal(
    statusOf(() => run(db, BANKER, 'dealContact.add', input)),
    409,
  );
  assert.equal(
    statusOf(() => run(db, BANKER, 'dealContact.add', { ...input, role: 'king' })),
    400,
  );
  assert.equal(
    statusOf(() => run(db, BANKER, 'dealContact.add', { ...input, contactId: 'missing' })),
    404,
  );
});

test('dealContact.add refuses an archived contact', () => {
  const db = freshDatabase();
  const deal = newDeal(db);
  const contact = addContact(db);
  const archived = run(db, BANKER, 'contact.archive', { id: contact }, 1);
  assert.equal(archived.version, 2);
  const input = { dealId: deal.id, contactId: contact, role: 'outside_cpa' };
  assert.equal(
    statusOf(() => run(db, BANKER, 'dealContact.add', input)),
    409,
  );
});

test('makePrimary on add sets the primary contact and audits the deal', () => {
  const db = freshDatabase();
  const deal = newDeal(db);
  const contact = addContact(db);
  run(db, BANKER, 'dealContact.add', {
    dealId: deal.id,
    contactId: contact,
    role: 'decision_maker',
    makePrimary: true,
  });
  assert.equal(dealRow(db, deal.id).primary_contact_id, contact);
  const audited = db
    .prepare("SELECT count(*) AS n FROM audit_log WHERE record_type = 'deal' AND record_id = ?")
    .get(deal.id) as { n: number };
  assert.ok(audited.n >= 2);
});

test('deal.setPrimaryContact needs the contact on the deal unless asked to add them', () => {
  const db = freshDatabase();
  const deal = newDeal(db);
  const contact = addContact(db);
  assert.equal(
    statusOf(() =>
      run(db, ANALYST, 'deal.setPrimaryContact', { id: deal.id, contactId: contact }, 1),
    ),
    403,
  );
  assert.equal(
    statusOf(() =>
      run(db, BANKER, 'deal.setPrimaryContact', { id: deal.id, contactId: contact }, 1),
    ),
    409,
  );
  const result = run(
    db,
    BANKER,
    'deal.setPrimaryContact',
    { id: deal.id, contactId: contact, addIfMissing: true },
    1,
  );
  assert.equal(result.version, 2);
  assert.deepEqual(roles(db, deal.id, contact), ['decision_maker']);
  assert.equal(dealRow(db, deal.id).primary_contact_id, contact);
  assert.equal(
    statusOf(() =>
      run(db, BANKER, 'deal.setPrimaryContact', { id: deal.id, contactId: contact }, 2),
    ),
    409,
  );
  assert.equal(
    statusOf(() =>
      run(db, BANKER, 'deal.setPrimaryContact', { id: deal.id, contactId: contact }, 1),
    ),
    409,
  );
});

test('removing the primary contact last role clears the primary contact', () => {
  const db = freshDatabase();
  const deal = newDeal(db);
  const contact = addContact(db);
  for (const role of ['guarantor', 'decision_maker']) {
    run(db, BANKER, 'dealContact.add', {
      dealId: deal.id,
      contactId: contact,
      role,
      makePrimary: role === 'guarantor',
    });
  }
  const remove = { dealId: deal.id, contactId: contact };
  assert.equal(
    statusOf(() => run(db, ANALYST, 'dealContact.remove', { ...remove, role: 'guarantor' })),
    403,
  );
  run(db, BANKER, 'dealContact.remove', { ...remove, role: 'guarantor' });
  assert.equal(dealRow(db, deal.id).primary_contact_id, contact);
  run(db, BANKER, 'dealContact.remove', { ...remove, role: 'decision_maker' });
  assert.equal(dealRow(db, deal.id).primary_contact_id, null);
  assert.equal(count(db, 'deal_contacts'), 0);
  assert.equal(
    statusOf(() => run(db, BANKER, 'dealContact.remove', { ...remove, role: 'decision_maker' })),
    404,
  );
  const audited = db
    .prepare("SELECT count(*) AS n FROM audit_log WHERE command = 'dealContact.remove'")
    .get() as { n: number };
  assert.equal(audited.n, 3);
});
