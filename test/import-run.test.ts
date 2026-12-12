import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import { runImport } from '../src/import/run.ts';
import type { ImportOptions } from '../src/import/run.ts';
import { ADMIN, BANKER, count, freshDatabase, run, statusOf } from './helpers.ts';

const FIXTURES = new URL('./fixtures/import/', import.meta.url).pathname;
const reportDir = mkdtempSync(join(tmpdir(), 'crm-import-'));

function importFile(
  db: DatabaseSync,
  file: string,
  kind: ImportOptions['kind'],
  commit: boolean,
  actor = ADMIN.id,
) {
  const system = kind === 'memberships' || kind === 'loans' ? 'core' : 'hubspot';
  return runImport(db, { system, kind, file: FIXTURES + file, commit, actor, reportDir });
}

function databaseWithOwner(): DatabaseSync {
  const db = freshDatabase();
  db.prepare("UPDATE users SET email = 'test-banker@example.test' WHERE id = ?").run(BANKER.id);
  return db;
}

test('a dry run writes only the batch row and a report', () => {
  const db = databaseWithOwner();
  const result = importFile(db, 'hubspot-companies.csv', 'companies', false);
  assert.equal(result.summary.rowsRead, 3);
  assert.equal(result.summary.created, 3);
  assert.equal(count(db, 'companies'), 0);
  assert.equal(count(db, 'source_records'), 0);
  assert.equal(count(db, 'audit_log'), 0);
  const batch = db.prepare('SELECT status, summary FROM import_batches').get() as {
    status: string;
    summary: string;
  };
  assert.equal(batch.status, 'dry_run');
  assert.equal(JSON.parse(batch.summary).rowsRead, 3);
  const report = JSON.parse(readFileSync(result.reportPath, 'utf8'));
  assert.equal(report.rows.length, 3);
});

test('commit creates records linked to source records, and the second run skips them', () => {
  const db = databaseWithOwner();
  const first = importFile(db, 'hubspot-companies.csv', 'companies', true);
  assert.equal(first.summary.created, 3);
  assert.equal(count(db, 'companies'), 3);
  const linked = db
    .prepare(
      `SELECT c.legal_name, c.annual_revenue_cents, c.owner_id, s.source_locator, s.source_key,
              s.record_id, s.payload, c.id
       FROM companies c JOIN source_records s ON s.id = c.source_record_id
       WHERE s.source_key = 'company:101'`,
    )
    .get() as Record<string, string | number>;
  assert.equal(linked.legal_name, 'Acme Widgets LLC');
  assert.equal(linked.annual_revenue_cents, 125000000);
  assert.equal(linked.owner_id, BANKER.id);
  assert.equal(linked.source_locator, 'row 2');
  assert.equal(linked.record_id, linked.id);
  assert.equal(
    db.prepare('SELECT status FROM import_batches WHERE id = ?').get(first.batchId)?.status,
    'committed',
  );
  const second = importFile(db, 'hubspot-companies.csv', 'companies', true);
  assert.equal(second.summary.created, 0);
  assert.equal(second.summary.skippedAlreadyImported, 3);
  assert.equal(count(db, 'companies'), 3);
});

test('a shared company name is listed as a duplicate and never merged', () => {
  const db = databaseWithOwner();
  const existing = run(db, ADMIN, 'company.create', { legalName: 'Birch & Sons Inc' });
  const result = importFile(db, 'hubspot-companies.csv', 'companies', true);
  assert.equal(count(db, 'companies'), 4);
  const byRow = Object.fromEntries(result.summary.duplicates.map((item) => [item.row, item]));
  assert.deepEqual(byRow[3]?.existingIds, [existing.id]);
  assert.deepEqual(byRow[4]?.earlierRows, [2]);
  assert.deepEqual(byRow[4]?.existingIds, []);
});

test('a shared email is listed as a duplicate and both contacts are kept', () => {
  const db = databaseWithOwner();
  importFile(db, 'hubspot-companies.csv', 'companies', true);
  const result = importFile(db, 'hubspot-contacts.csv', 'contacts', true);
  assert.equal(count(db, 'contacts'), 2);
  assert.equal(result.summary.duplicates.length, 1);
  assert.equal(result.summary.duplicates[0]?.row, 3);
  assert.deepEqual(result.summary.duplicates[0]?.earlierRows, [2]);
  assert.equal(count(db, 'company_contacts'), 2);
});

test('columns that look like tax or account numbers are dropped and never stored', () => {
  const db = databaseWithOwner();
  const result = importFile(db, 'hubspot-companies.csv', 'companies', true);
  assert.deepEqual(result.summary.droppedColumns, ['Tax ID']);
  const payloads = db.prepare('SELECT payload FROM source_records').all() as { payload: string }[];
  assert.ok(payloads.every((row) => !row.payload.includes('12-3456789')));
  const loans = importFile(db, 'core-loans.csv', 'loans', false);
  assert.deepEqual(loans.summary.droppedColumns, ['account_number']);
});

test('deals import with their company, contact, owner and stage; unknown stages are errors', () => {
  const db = databaseWithOwner();
  importFile(db, 'hubspot-companies.csv', 'companies', true);
  importFile(db, 'hubspot-contacts.csv', 'contacts', true);
  const bad = importFile(db, 'hubspot-deals-bad-stage.csv', 'deals', true);
  assert.equal(bad.summary.errors.length, 1);
  assert.match(
    bad.summary.errors[0]?.message ?? '',
    /Stage "Negotiating" in pipeline "Commercial lending" has no mapping.*Imports page/,
  );
  assert.equal(count(db, 'deals'), 0);
  const failed = db.prepare('SELECT status FROM import_batches WHERE id = ?').get(bad.batchId);
  assert.equal(failed?.status, 'failed');
  const good = importFile(db, 'hubspot-deals.csv', 'deals', true);
  assert.deepEqual(good.summary.errors, []);
  const deals = db
    .prepare(
      `SELECT d.name, d.status, d.origin, d.amount_cents, d.owner_id, d.primary_contact_id,
              s.name AS stage, d.source_record_id
       FROM deals d JOIN pipeline_stages s ON s.id = d.stage_id ORDER BY d.name`,
    )
    .all() as Record<string, string | number | null>[];
  assert.equal(deals.length, 2);
  assert.equal(deals[0]?.stage, 'Underwriting');
  assert.equal(deals[0]?.origin, 'import');
  assert.equal(deals[0]?.amount_cents, 25000000);
  assert.equal(deals[0]?.owner_id, BANKER.id);
  assert.ok(deals[0]?.primary_contact_id);
  assert.equal(deals[1]?.status, 'won');
  assert.ok(deals.every((deal) => deal.source_record_id));
  const people = db
    .prepare(
      `SELECT dc.contact_id FROM deal_contacts dc JOIN deals d ON d.id = dc.deal_id
       WHERE d.name = 'Acme equipment line'`,
    )
    .all() as { contact_id: string }[];
  assert.equal(people.length, 2, 'both associated contacts are on the deal');
  assert.ok(people.some((row) => row.contact_id === deals[0]?.primary_contact_id));
});

test('a deal whose company was not imported is an error row', () => {
  const db = databaseWithOwner();
  const result = importFile(db, 'hubspot-deals.csv', 'deals', false);
  assert.equal(result.summary.errors.length, 2);
  assert.match(result.summary.errors[0]?.message ?? '', /has not been imported/);
});

function addMemberCompanies(db: DatabaseSync): void {
  run(db, ADMIN, 'branch.create', { name: 'Main' });
  run(db, ADMIN, 'company.create', { legalName: 'Acme Widgets LLC' });
  run(db, ADMIN, 'company.create', { legalName: 'Birch & Sons Inc' });
}

test('memberships and loans import from the core extract', () => {
  const db = databaseWithOwner();
  addMemberCompanies(db);
  const members = importFile(db, 'core-memberships.csv', 'memberships', true);
  assert.deepEqual(members.summary.errors, []);
  assert.equal(count(db, 'memberships'), 2);
  const closed = db
    .prepare("SELECT closed_on, branch_id FROM memberships WHERE member_number = '0005678'")
    .get();
  assert.equal(closed?.closed_on, '2024-01-31');
  assert.ok(closed?.branch_id);
});

test('loans import with cents, basis points, officer and closing', () => {
  const db = databaseWithOwner();
  addMemberCompanies(db);
  importFile(db, 'core-memberships.csv', 'memberships', true);
  const loans = importFile(db, 'core-loans.csv', 'loans', true);
  assert.deepEqual(loans.summary.errors, []);
  const rows = db
    .prepare(
      `SELECT loan_number, original_amount_cents, current_balance_cents, rate_bps, status, officer_id
       FROM loans ORDER BY loan_number`,
    )
    .all() as Record<string, string | number>[];
  assert.equal(rows[0]?.original_amount_cents, 50000000);
  assert.equal(rows[0]?.current_balance_cents, 42050025);
  assert.equal(rows[0]?.rate_bps, 625);
  assert.equal(rows[0]?.status, 'booked');
  assert.equal(rows[0]?.officer_id, BANKER.id);
  assert.equal(rows[1]?.status, 'paid_off');
  assert.equal(rows[1]?.rate_bps, 700);
  assert.equal(rows[1]?.officer_id, ADMIN.id);
});

test('a holder name that matches two companies is an error, never a guess', () => {
  const db = databaseWithOwner();
  importFile(db, 'hubspot-companies.csv', 'companies', true);
  const result = importFile(db, 'core-memberships.csv', 'memberships', false);
  assert.match(result.summary.errors[0]?.message ?? '', /More than one record/);
});

test('only an active admin may run an import, and the file must match the system', () => {
  const db = databaseWithOwner();
  assert.equal(
    statusOf(() => importFile(db, 'hubspot-companies.csv', 'companies', true, BANKER.id)),
    403,
  );
  assert.equal(
    statusOf(() => importFile(db, 'hubspot-companies.csv', 'companies', true, 'nobody')),
    403,
  );
  assert.equal(count(db, 'companies'), 0);
  assert.equal(
    statusOf(() =>
      runImport(db, {
        system: 'core',
        kind: 'companies',
        file: FIXTURES + 'hubspot-companies.csv',
        commit: false,
        actor: ADMIN.id,
        reportDir,
      }),
    ),
    400,
  );
});

test('import.row is refused to every role but an admin acting as an importer', () => {
  const db = databaseWithOwner();
  const input = { kind: 'companies', sourceRecordId: 'x', data: {} };
  assert.equal(
    statusOf(() => run(db, BANKER, 'import.row', input)),
    403,
  );
  assert.equal(
    statusOf(() => run(db, ADMIN, 'import.row', input)),
    403,
  );
});

test('only mapped columns are stored: unlisted identity and account columns never land anywhere', () => {
  const db = databaseWithOwner();
  const file = join(mkdtempSync(join(tmpdir(), 'crm-allow-')), 'companies.csv');
  const header = 'Record ID,Company name,EIN,acct_no,Account #,SS#,ABA,Notes';
  const row = '501,Cedar Co,98-1112223,77700011,88800022,123-45-6789,021000021,call back';
  writeFileSync(file, `${header}\n${row}\n`);
  const result = runImport(db, {
    system: 'hubspot',
    kind: 'companies',
    file,
    commit: true,
    actor: ADMIN.id,
    reportDir,
  });
  assert.equal(result.summary.created, 1);
  assert.deepEqual(result.summary.droppedColumns, [
    'EIN',
    'acct_no',
    'Account #',
    'SS#',
    'ABA',
    'Notes',
  ]);
  const everything = [
    JSON.stringify(db.prepare('SELECT * FROM source_records').all()),
    JSON.stringify(db.prepare('SELECT * FROM audit_log').all()),
    JSON.stringify(db.prepare('SELECT * FROM import_batches').all()),
    readFileSync(result.reportPath, 'utf8'),
  ].join('\n');
  for (const secret of [
    '98-1112223',
    '77700011',
    '88800022',
    '123-45-6789',
    '021000021',
    'call back',
  ]) {
    assert.ok(!everything.includes(secret), secret);
  }
});

test('a malformed row is a row error and the other rows still read', () => {
  const db = databaseWithOwner();
  const file = join(mkdtempSync(join(tmpdir(), 'crm-bad-')), 'companies.csv');
  writeFileSync(file, 'Record ID,Company name\n601,Good Co\n602,"Bad"x\n603\n604,Fine Co\n');
  const result = runImport(db, {
    system: 'hubspot',
    kind: 'companies',
    file,
    commit: false,
    actor: ADMIN.id,
    reportDir,
  });
  assert.equal(result.summary.created, 2);
  assert.deepEqual(
    result.summary.errors.map((error) => error.row),
    [3, 4],
  );
});
