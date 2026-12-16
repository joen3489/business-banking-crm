import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { cents, count, createdAt, date, state } from '../src/import/cells.ts';
import { CellError } from '../src/import/mappings.ts';
import { freshDatabase } from './helpers.ts';
import {
  databaseWithBankers,
  importConsultantParents,
  importFile,
  mapConsultantDeals,
  tempCsv,
} from './import-fixtures.ts';

const ignore = () => undefined;

test('amounts accept 1.2M, 250k, $1,200,000 and plain dollars, and refuse negatives', () => {
  assert.equal(cents('1.2M', ignore), 120_000_000);
  assert.equal(cents('250k', ignore), 25_000_000);
  assert.equal(cents('$1,200,000', ignore), 120_000_000);
  assert.equal(cents('$850,000.00', ignore), 85_000_000);
  assert.equal(cents('12.50', ignore), 1250);
  for (const negative of ['(15000)', '-15000', '($1,250.00)']) {
    assert.throws(() => cents(negative, ignore), /negative amount/);
  }
  for (const bad of ['about 250k', '1.2.3M', '12.345', '$']) {
    assert.throws(() => cents(bad, ignore), CellError);
  }
});

test('employee counts take the lower bound of a range, with a warning', () => {
  const warnings: string[] = [];
  assert.equal(
    count('25-50', (message) => warnings.push(message)),
    25,
  );
  assert.equal(count('1,200', ignore), 1200);
  assert.equal(warnings.length, 1);
  assert.throws(() => count('many', ignore), CellError);
});

test('dates accept US month/day, two or four digit years, and never crash on a bad day', () => {
  assert.equal(date('12/31/26', ignore), '2026-12-31');
  assert.equal(date('12/31/2026', ignore), '2026-12-31');
  assert.equal(date('3/5/99', ignore), '1999-03-05');
  assert.equal(date('2026-09-30', ignore), '2026-09-30');
  assert.equal(createdAt('2023-01-04 10:12', ignore), '2023-01-04T15:12:00.000Z');
  assert.equal(createdAt('2023-06-01', ignore), '2023-06-01T12:00:00.000Z');
  for (const bad of ['2/30/2026', '13/1/2026', 'soon', '2026-02-30']) {
    assert.throws(() => date(bad, ignore), /is not a date/, bad);
  }
});

test('US state names become two-letter codes; other text stays as typed', () => {
  assert.equal(state('Ohio', ignore), 'OH');
  assert.equal(state('oh', ignore), 'OH');
  assert.equal(state('District of Columbia', ignore), 'DC');
  assert.equal(state('Ontario', ignore), 'Ontario');
});

test('the messy companies file: blank rows skipped, markers read as empty, states and ranges fixed', () => {
  const db = databaseWithBankers();
  const result = importFile(db, 'consultant-companies.csv', 'companies');
  const { summary } = result;
  assert.equal(summary.blankRows, 1);
  assert.ok(!summary.errors.some((note) => note.row === 12), 'the blank row is not an error');
  const messages = summary.warnings.map((note) => `${note.row}: ${note.message}`).join('\n');
  assert.match(messages, /5: Annual revenue: "N\/A" was read as empty/);
  assert.match(messages, /5: Number of employees: "25-50" is a range; the lower bound 25 was used/);
  assert.deepEqual(
    summary.errors.map((note) => [note.row, note.key, note.name]),
    [
      [6, '9005', ''],
      [8, '9007', '"Big Al\'s" Auto Body'],
      [9, '', 'Orphan No Record Id Inc'],
      [10, '9001', 'Harborview Marine Supply, LLC'],
    ],
  );
  assert.match(
    summary.errors[1]?.message ?? '',
    /Annual revenue: "\(15000\)" is a negative amount/,
  );
});

test('committed companies hold normalised states, ranges, 1.2M and owner fallbacks', () => {
  const db = databaseWithBankers();
  const file = tempCsv(
    [
      'Record ID,Company name,State,Annual revenue,Number of employees,Company owner email',
      '1,Brindle Creek Bakery,Ohio,1.2M,25-50,jordan.blake@cu-demo.test',
      '2,Kestrel Vet,OH,"$850,000.00",14,PRIYA.NAIR@CU-DEMO.TEST',
      '3,Tidewater,Michigan,250k,TBD,-',
    ].join('\n'),
  );
  const result = importFile(db, file, 'companies', true);
  assert.deepEqual(result.summary.errors, []);
  const rows = db
    .prepare(
      'SELECT legal_name, state, annual_revenue_cents, employee_count, owner_id FROM companies ORDER BY legal_name',
    )
    .all() as Record<string, unknown>[];
  assert.deepEqual(
    rows.map((row) => [row.state, row.annual_revenue_cents, row.employee_count]),
    [
      ['OH', 120_000_000, 25],
      ['OH', 85_000_000, 14],
      ['MI', 25_000_000, null],
    ],
  );
  assert.equal(rows[1]?.owner_id, 'user-priya.nair');
  assert.equal(rows[0]?.owner_id, 'test-admin');
  assert.match(result.summary.warnings.map((note) => note.message).join('\n'), /jordan\.blake/);
});

test('every error of a row is reported at once, with its row, key and name', () => {
  const db = databaseWithBankers();
  importConsultantParents(db);
  mapConsultantDeals(db);
  const result = importFile(db, 'consultant-deals-three-errors.csv', 'deals');
  const errors = result.summary.errors.filter((note) => note.row === 3);
  assert.equal(errors.length, 3, errors.map((note) => note.message).join(' | '));
  const text = errors.map((note) => note.message).join('\n');
  assert.match(text, /Amount: "about 250k" is not a dollar amount/);
  assert.match(text, /Close date: "31st of December" is not a date/);
  assert.match(
    text,
    /Stage "Appointment Scheduling Soon" in pipeline "Commercial lending" has no mapping/,
  );
  assert.ok(errors.every((note) => note.key === '5002' && note.name === 'Kestrel equipment'));
  assert.equal(result.summary.created, 1);
});

test('the messy deals file: row 3, which cost three runs before, now reads with warnings only', () => {
  const db = databaseWithBankers();
  importConsultantParents(db);
  mapConsultantDeals(db);
  const result = importFile(db, 'consultant-deals.csv', 'deals');
  const row3 = result.summary.errors.filter((note) => note.row === 3);
  assert.deepEqual(row3, []);
  const warned = result.summary.warnings.filter((note) => note.row === 3).map((n) => n.message);
  assert.deepEqual(warned, ['Close date: "TBD" was read as empty']);
  assert.deepEqual(
    result.summary.errors.map((note) => note.row),
    [7, 8],
  );
});

test('a committed deals file keeps 250k, 12/31/26 and the mapped stage', () => {
  const db = databaseWithBankers();
  importConsultantParents(db);
  mapConsultantDeals(db);
  const result = importFile(db, 'consultant-deals2.csv', 'deals', true);
  assert.deepEqual(result.summary.errors, []);
  const deal = (name: string) =>
    db.prepare('SELECT * FROM deals WHERE name = ?').get(name) as Record<string, unknown>;
  assert.equal(deal('Tidewater LOC').expected_close_on, '2026-12-31');
  assert.equal(deal('Kestrel equipment').amount_cents, 25_000_000);
  assert.equal(deal('Harborview warehouse purchase').amount_cents, 185_000_000);
});

test('a negative deal amount is refused with a clear message', () => {
  const db = databaseWithBankers();
  importConsultantParents(db);
  const file = tempCsv(
    [
      'Record ID,Deal name,Pipeline,Deal stage,Amount,Associated company record ID',
      '1,Refund,Commercial lending,Lead,(15000),9001',
    ].join('\n'),
  );
  const result = importFile(db, file, 'deals');
  assert.match(result.summary.errors[0]?.message ?? '', /Amount: "\(15000\)" is a negative amount/);
});

test('a dry run writes a CSV of failed rows beside the report, without unread columns', () => {
  const db = freshDatabase();
  const file = tempCsv(
    [
      'Record ID,Company name,Annual revenue,SSN',
      '1,Good Co,100,111-22-3333',
      '2,Bad Co,lots,444-55-6666',
      '3,,5,777-88-9999',
    ].join('\n'),
  );
  const result = importFile(db, file, 'companies');
  assert.ok(result.failedRowsPath?.endsWith(`${result.batchId}-failed-rows.csv`));
  assert.equal(result.summary.failedRowsFile, result.failedRowsPath);
  const text = readFileSync(result.failedRowsPath ?? '', 'utf8');
  const lines = text.trim().split('\n');
  assert.equal(lines[0], 'Row,Problems,Record ID,Company name,Annual revenue');
  assert.equal(lines[1], '3,"Annual revenue: ""lots"" is not a dollar amount",2,Bad Co,lots');
  assert.equal(lines[2], '4,Missing Company name,3,,5');
  assert.ok(!text.includes('444-55-6666'), 'an unread SSN column is never copied');
  assert.ok(!text.includes('Good Co'));
  assert.equal(readFileSync(result.reportPath, 'utf8').includes('failedRowsFile'), true);
});

test('a clean file writes no failed rows file', () => {
  const db = freshDatabase();
  const result = importFile(db, tempCsv('Record ID,Company name\n1,Fine Co\n'), 'companies');
  assert.equal(result.failedRowsPath, undefined);
  assert.equal(result.summary.failedRowsFile, undefined);
});
