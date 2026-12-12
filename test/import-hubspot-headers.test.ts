import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { Kind } from '../src/import/mappings.ts';
import { HEADER_ALIASES, canonicalHeaders, columnWarning } from '../src/import/headers.ts';
import { ADMIN, freshDatabase, run } from './helpers.ts';
import { importFile, tempCsv } from './import-fixtures.ts';

const DOC = readFileSync(new URL('../docs/import.md', import.meta.url), 'utf8');

test('golden: a HubSpot export with its own headers reads all 10 columns', () => {
  const db = freshDatabase();
  run(db, ADMIN, 'importMapping.set', {
    kind: 'owner',
    sourceValue: 'Priya Nair',
    target: 'test-banker',
  });
  const result = importFile(db, 'hubspot-real-headers.csv', 'companies', true);
  assert.deepEqual(result.summary.droppedColumns, []);
  assert.deepEqual(result.summary.missingColumns, []);
  assert.equal(result.summary.columnCount, 11);
  assert.equal(result.summary.columnWarning, null);
  assert.equal(result.summary.created, 1);
  assert.deepEqual(result.summary.errors, []);
  assert.deepEqual(result.summary.warnings, []);
  const company = db.prepare('SELECT * FROM companies').get() as Record<string, unknown>;
  assert.equal(company.website, 'juniperrx.example');
  assert.equal(company.phone, '555-0150');
  assert.equal(company.city, 'Canton');
  assert.equal(company.state, 'OH');
  assert.equal(company.postal_code, '44702');
  assert.equal(company.industry, 'Retail');
  assert.equal(company.annual_revenue_cents, 90000000);
  assert.equal(company.employee_count, 9);
  assert.equal(company.owner_id, 'test-banker');
});

test('every default HubSpot header of companies, contacts and deals is read, in any capitalisation', () => {
  const cases: [Kind, string[], string[]][] = [
    [
      'companies',
      [
        'Company Domain Name',
        'Phone Number',
        'State/Region',
        'Postal Code',
        'Annual Revenue',
        'Number of Employees',
        'Company owner',
        'Create Date',
      ],
      [
        'Domain',
        'Phone',
        'State',
        'Postal code',
        'Annual revenue',
        'Number of employees',
        'Company owner email',
        'Create Date',
      ],
    ],
    [
      'contacts',
      ['First Name', 'Phone Number', 'Job Title', 'Associated Company IDs', 'Contact owner'],
      ['First name', 'Phone', 'Job title', 'Associated company record ID', 'Contact owner email'],
    ],
    [
      'deals',
      ['Deal Name', 'Deal Stage', 'Close Date', 'Associated Contact IDs', 'Deal owner', 'Amount'],
      [
        'Deal name',
        'Deal stage',
        'Close date',
        'Associated contact record IDs',
        'Deal owner email',
        'Amount',
      ],
    ],
  ];
  for (const [kind, names, expected] of cases) {
    assert.deepEqual(canonicalHeaders(kind, names), expected, kind);
  }
  assert.deepEqual(canonicalHeaders('companies', ['PHONE NUMBER', ' state/region ']), [
    'Phone',
    'State',
  ]);
});

test('the doc lists every header alias', () => {
  for (const aliases of Object.values(HEADER_ALIASES)) {
    for (const names of Object.values(aliases)) {
      for (const alias of names) {
        assert.ok(DOC.includes(`\`${alias}\``), `docs/import.md does not list ${alias}`);
      }
    }
  }
});

test('a column that appears twice is read once and the other is reported as not read', () => {
  const db = freshDatabase();
  const file = tempCsv('Record ID,Company name,Phone,Phone Number\n1,Acme,111,222\n');
  const result = importFile(db, file, 'companies');
  assert.deepEqual(result.summary.droppedColumns, ['Phone Number']);
});

test('dropped and missing columns lead the summary, naming each one', () => {
  const db = freshDatabase();
  const file = tempCsv('Record ID,Company name,Fax,Tax ID,Notes\n1,Acme,1,2,3\n');
  const result = importFile(db, file, 'companies');
  const warning = result.summary.columnWarning ?? '';
  assert.match(warning, /3 of 5 columns will not be read: Fax, Tax ID, Notes\./);
  for (const missing of ['Domain', 'Phone', 'State', 'Annual revenue', 'Company owner email']) {
    assert.ok(warning.includes(missing), `${missing} is named as missing`);
  }
  assert.equal(result.summary.errors.length, 0);
  assert.equal(Object.keys(result.summary)[0], 'system');
  assert.equal(columnWarning({ columnCount: 2, droppedColumns: [] }), null);
});

test('the batch page leads with the column warning and the list marks the batch', async () => {
  const db = freshDatabase();
  const file = tempCsv('Record ID,Company name,Fax\n1,Acme,1\n');
  const { batchId } = importFile(db, file, 'companies');
  const { importDetailPage, importsPage } = await import('../src/http/pages/import-pages.ts');
  const page = String(importDetailPage(db, batchId));
  assert.ok(page.indexOf('1 of 3 columns will not be read: Fax') > 0);
  assert.ok(page.indexOf('will not be read') < page.indexOf('Counts'));
  assert.match(String(importsPage(db)), /Columns dropped/);
});
