import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import { findAdmin } from '../src/import/admin.ts';
import { importDetailPage } from '../src/http/pages/import-pages.ts';
import { ADMIN, BANKER, MANAGER, run, statusOf } from './helpers.ts';
import {
  databaseWithBankers,
  importConsultantParents,
  importFile,
  tempCsv,
} from './import-fixtures.ts';

function linkedCompanies(db: DatabaseSync, contactName: string): string[] {
  const rows = db
    .prepare(
      `SELECT co.legal_name AS name FROM company_contacts cc
       JOIN contacts c ON c.id = cc.contact_id JOIN companies co ON co.id = cc.company_id
       WHERE c.display_name = ? ORDER BY cc.rowid`,
    )
    .all(contactName) as { name: string }[];
  return rows.map((row) => row.name);
}

test('a contact with 9008;9001 gets Tidewater first and Harborview as an additional company', () => {
  const db = databaseWithBankers();
  importConsultantParents(db);
  const sam = db
    .prepare("SELECT display_name FROM contacts WHERE display_name = 'Sam Pruitt'")
    .get();
  assert.ok(sam, 'the second contacts file imports Sam');
  assert.deepEqual(linkedCompanies(db, 'Sam Pruitt'), [
    'Tidewater Brewing Cooperative',
    'Harborview Marine Supply, LLC',
  ]);
});

test('an associated company that is not in the file is named in a warning', () => {
  const db = databaseWithBankers();
  importFile(db, 'consultant-companies2.csv', 'companies', true);
  const result = importFile(db, 'consultant-contacts.csv', 'contacts');
  const gwen = result.summary.warnings.filter((note) => note.row === 6).map((n) => n.message);
  assert.deepEqual(gwen, ['company 9999 has not been imported; link left empty']);
  const sam = result.summary.warnings.filter((note) => note.row === 7);
  assert.deepEqual(sam, []);
});

test('a missing company in a list is named; the others still link', () => {
  const db = databaseWithBankers();
  importFile(db, 'consultant-companies2.csv', 'companies', true);
  const file = tempCsv(
    ['Record ID,First name,Associated Company IDs', '1,Pat,9999; 9008 ;9001'].join('\n'),
  );
  const result = importFile(db, file, 'contacts', true);
  assert.deepEqual(
    result.summary.warnings.map((note) => note.message),
    ['company 9999 has not been imported; link left empty'],
  );
  assert.deepEqual(linkedCompanies(db, 'Pat'), [
    'Tidewater Brewing Cooperative',
    'Harborview Marine Supply, LLC',
  ]);
});

test('contacts take Contact owner or Contact owner email; an unknown email falls back to the admin', () => {
  const db = databaseWithBankers();
  const file = tempCsv(
    [
      'Record ID,First name,Contact owner',
      '1,Ann,priya.nair@cu-demo.test',
      '2,Ben,jordan.blake@cu-demo.test',
      '3,Cy,',
    ].join('\n'),
  );
  const result = importFile(db, file, 'contacts', true);
  const owners = db.prepare('SELECT first_name, owner_id FROM contacts ORDER BY first_name').all();
  assert.deepEqual(
    owners.map((row) => [row.first_name, row.owner_id]),
    [
      ['Ann', 'user-priya.nair'],
      ['Ben', ADMIN.id],
      ['Cy', null],
    ],
  );
  assert.deepEqual(
    result.summary.warnings.map((note) => [note.row, note.message]),
    [[3, 'No user matches the owner "jordan.blake@cu-demo.test"; assigned to the importing admin']],
  );
  const second = tempCsv('Record ID,First name,Contact owner email\n4,Di,TOM.REYES@cu-demo.test\n');
  importFile(db, second, 'contacts', true);
  const di = db.prepare("SELECT owner_id FROM contacts WHERE first_name = 'Di'").get();
  assert.equal(di?.owner_id, 'user-tom.reyes');
});

test('--actor accepts an active admin email in any capitalisation, or an id', () => {
  const db = databaseWithBankers();
  assert.equal(findAdmin(db, 'TEST-ADMIN@example.test').id, ADMIN.id);
  assert.equal(findAdmin(db, ' test-admin@example.test ').id, ADMIN.id);
  assert.equal(findAdmin(db, ADMIN.id).id, ADMIN.id);
  const file = tempCsv('Record ID,Company name\n1,Acme\n');
  const result = importFile(db, file, 'companies', true, 'test-admin@example.test');
  assert.equal(result.summary.created, 1);
});

test('the --actor error says which part failed', () => {
  const db = databaseWithBankers();
  db.prepare("UPDATE users SET status = 'disabled' WHERE id = ?").run(MANAGER.id);
  const failure = (reference: string) => {
    try {
      findAdmin(db, reference);
    } catch (error) {
      return error as Error & { status: number };
    }
    throw new Error('expected a refusal');
  };
  assert.match(failure('nobody@example.test').message, /No user matches "nobody@example.test"/);
  assert.match(failure('test-banker@example.test').message, /is a banker, not an admin/);
  assert.match(failure(MANAGER.id).message, /is not an active user \(status: disabled\)/);
  assert.equal(failure('test-banker@example.test').status, 403);
  assert.equal(
    statusOf(() => importFile(db, tempCsv('Record ID\n1\n'), 'companies', false, BANKER.id)),
    403,
  );
});

test('the Duplicates table shows each existing record by name and links to it', () => {
  const db = databaseWithBankers();
  const existing = run(db, ADMIN, 'company.create', { legalName: 'Brindle Creek Bakery' });
  const result = importFile(db, 'consultant-companies2.csv', 'companies');
  const duplicate = result.summary.duplicates.find((note) => note.value === 'Brindle Creek Bakery');
  assert.deepEqual(duplicate?.existing, [{ id: existing.id, name: 'Brindle Creek Bakery' }]);
  const page = String(importDetailPage(db, result.batchId));
  assert.ok(page.includes(`<a href="/companies/${existing.id}">Brindle Creek Bakery</a>`));
  assert.ok(!page.includes('/companies/duplicates'));
});

test('a duplicate contact email links to the contact, not the companies page', () => {
  const db = databaseWithBankers();
  importFile(db, 'consultant-companies2.csv', 'companies', true);
  const person = run(db, ADMIN, 'contact.create', {
    firstName: 'Renata',
    lastName: 'Okafor',
    email: 'renata@harborviewmarine.example',
  });
  const result = importFile(db, 'consultant-contacts2.csv', 'contacts');
  const page = String(importDetailPage(db, result.batchId));
  assert.ok(page.includes(`<a href="/contacts/${person.id}">Renata Okafor</a>`));
});

test('an owner given by name matches only one active user with that exact full name', () => {
  const db = databaseWithBankers();
  db.prepare("UPDATE users SET display_name = 'Priya Nair' WHERE id = 'user-priya.nair'").run();
  const refused = (value: string) =>
    `Owner "${value}" is not the full name of exactly one active user. Map it on the Imports page or use the email.`;
  const file = tempCsv(
    [
      'Record ID,First name,Contact owner',
      '1,Ann,  PRIYA NAIR ',
      '2,Ben,Jordan Blake',
      '3,Cy,Priya',
    ].join('\n'),
  );
  const result = importFile(db, file, 'contacts', true);
  assert.deepEqual(
    result.summary.errors.map((note) => [note.row, note.message]),
    [
      [3, refused('Jordan Blake')],
      [4, refused('Priya')],
    ],
  );
  db.prepare("UPDATE users SET display_name = 'Priya Nair' WHERE id = 'user-tom.reyes'").run();
  const twice = tempCsv('Record ID,First name,Contact owner\n1,Ann,Priya Nair\n');
  const again = importFile(db, twice, 'contacts');
  assert.equal(again.summary.errors[0]?.message, refused('Priya Nair'));
});
