import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runImport } from '../src/import/run.ts';
import { ADMIN, freshDatabase } from './helpers.ts';

const FIXTURES = new URL('./fixtures/import/', import.meta.url).pathname;
const reportDir = mkdtempSync(join(tmpdir(), 'crm-import-terms-'));

function importFile(
  db: ReturnType<typeof freshDatabase>,
  file: string,
  kind: 'companies' | 'deals',
) {
  return runImport(db, {
    system: 'hubspot',
    kind,
    file: FIXTURES + file,
    commit: true,
    actor: ADMIN.id,
    reportDir,
  });
}

test('a deal import reads the optional loan terms and next step columns', () => {
  const db = freshDatabase();
  importFile(db, 'hubspot-companies.csv', 'companies');
  const result = importFile(db, 'hubspot-deals-terms.csv', 'deals');
  assert.deepEqual(result.summary.errors, []);
  const deal = db.prepare('SELECT * FROM deals').get() as Record<string, string | number | null>;
  assert.equal(deal.rate_bps, 675);
  assert.equal(deal.term_months, 60);
  assert.equal(deal.amortization_months, 240);
  assert.equal(deal.purpose, 'Buy a building');
  assert.equal(deal.collateral, 'First lien');
  assert.equal(deal.property_address, '9 Oak Road');
  assert.equal(deal.next_step, 'Order appraisal');
  assert.equal(deal.next_step_on, '2027-04-02');
});
