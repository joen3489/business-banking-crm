import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AppError } from '../src/errors.ts';
import { BANKER, freshDatabase, run } from './helpers.ts';
import { pipelineId } from './deal-helpers.ts';

type Db = ReturnType<typeof freshDatabase>;
type Made = { dealId: string | null; companyId: string };

const owner = { firstName: 'Ana', lastName: 'Vega', companyRole: 'owner' };

function create(db: Db, input: Record<string, unknown>): Made {
  return run(db, BANKER, 'relationship.create', input) as unknown as Made;
}

/** A CPA with no company of her own: her firm is a referral source she is the contact of. */
function sourceCpa(db: Db) {
  const cpa = run(db, BANKER, 'contact.create', { firstName: 'Beth', lastName: 'Lindqvist' });
  const source = run(db, BANKER, 'referralSource.create', {
    kind: 'cpa',
    name: 'Lindqvist CPAs',
    contactId: cpa.id,
  });
  return { cpaId: cpa.id, sourceId: source.id };
}

function peopleOf(db: Db, companyId: string): string[] {
  const rows = db
    .prepare('SELECT contact_id FROM company_contacts WHERE company_id = ?')
    .all(companyId) as { contact_id: string }[];
  return rows.map((row) => row.contact_id);
}

test("a referral source's contact never joins the client's People; she becomes the deal's source", () => {
  const db = freshDatabase();
  const { cpaId, sourceId } = sourceCpa(db);
  for (const dealRole of ['referrer', 'other']) {
    const made = create(db, {
      company: { legalName: `Harbor Light ${dealRole}` },
      primary: owner,
      second: { contactId: cpaId, dealRole },
      deal: { pipelineId: pipelineId(db), product: 'term_loan' },
    });
    assert.equal(peopleOf(db, made.companyId).length, 1, dealRole);
    assert.ok(!peopleOf(db, made.companyId).includes(cpaId), dealRole);
    const deal = db.prepare('SELECT referral_source_id FROM deals WHERE id = ?').get(made.dealId);
    assert.equal(deal?.referral_source_id, sourceId, dealRole);
  }
});

test('a new person entered as Referrer is created without joining the client company', () => {
  const db = freshDatabase();
  const made = create(db, {
    company: { legalName: 'Cobalt Ridge' },
    primary: owner,
    second: { firstName: 'Rafael', lastName: 'Ortiz', dealRole: 'referrer' },
    deal: { pipelineId: pipelineId(db), product: 'term_loan' },
  });
  assert.equal(peopleOf(db, made.companyId).length, 1);
});

test('product is required when the pipeline has more than one; no silent first product', () => {
  const db = freshDatabase();
  const deal = { pipelineId: pipelineId(db), requestedAmountCents: 65_000_000 };
  assert.throws(
    () => create(db, { company: { legalName: 'No Product Co' }, primary: owner, deal }),
    (error: unknown) =>
      error instanceof AppError &&
      error.status === 400 &&
      /Product is needed/.test(error.message) &&
      error.issues?.[0]?.path === 'dealProduct',
  );
  assert.equal(db.prepare('SELECT count(*) AS n FROM deals').get()?.n, 0);
  const made = create(db, {
    company: { legalName: 'Chosen Product Co' },
    primary: owner,
    deal: { ...deal, product: 'equipment' },
  });
  const row = db.prepare('SELECT product FROM deals WHERE id = ?').get(made.dealId);
  assert.equal(row?.product, 'equipment');
});
