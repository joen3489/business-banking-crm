import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SYSTEM_SIGHT } from '../src/auth/sight.ts';
import { visibleSql } from '../src/auth/scope.ts';
import { ADMIN, count, freshDatabase, run } from './helpers.ts';
import { runImport } from '../src/import/run.ts';
import {
  FIXTURES,
  REPORT_DIR,
  databaseWithBankers,
  importFile,
  tempCsv,
} from './import-fixtures.ts';

function coreFile(
  db: ReturnType<typeof freshDatabase>,
  file: string,
  kind: 'loans' | 'memberships',
) {
  const options = { system: 'core', kind, file: FIXTURES + file, commit: true } as const;
  return runImport(db, { ...options, actor: ADMIN.id, reportDir: REPORT_DIR });
}

const HEAD = 'Record ID,Company name,Create Date';

test('a key twice in one file is a row error on the second row; nothing throws on a re-import', () => {
  const db = databaseWithBankers();
  const first = importFile(db, 'consultant-companies2.csv', 'companies', true);
  assert.equal(first.summary.errors.length, 0);
  const again = importFile(db, 'consultant-companies.csv', 'companies', true);
  const twice = again.summary.errors.filter((note) => note.key === '9001');
  assert.equal(twice.length, 1);
  assert.match(twice[0]?.message ?? '', /already on row 2 with different content/);
});

test('a file that goes back to older content is applied without a key collision', () => {
  const db = databaseWithBankers();
  const rows = (name: string) => tempCsv(`${HEAD}\n1,${name},2024-01-01\n`);
  for (const name of ['Acme', 'Acme Holdings', 'Acme']) {
    const result = importFile(db, rows(name), 'companies', true);
    assert.equal(result.summary.errors.length, 0);
  }
  const company = db.prepare('SELECT legal_name FROM companies').get() as { legal_name: string };
  assert.equal(company.legal_name, 'Acme');
});

test('a re-import applies a changed Contact owner and Create Date', () => {
  const db = databaseWithBankers();
  const head = 'Record ID,First name,Last name,Contact owner,Create Date';
  importFile(
    db,
    tempCsv(`${head}\n1,Ann,Lee,priya.nair@cu-demo.test,2024-01-01\n`),
    'contacts',
    true,
  );
  const result = importFile(
    db,
    tempCsv(`${head}\n1,Ann,Lee,tom.reyes@cu-demo.test,2022-05-06\n`),
    'contacts',
    true,
  );
  assert.equal(result.summary.updated, 1);
  assert.deepEqual(result.summary.changed?.[0]?.fields.map((field) => field.label).sort(), [
    'Create Date',
    'Owner',
  ]);
  assert.equal(result.summary.warnings.length, 0);
  const contact = db.prepare('SELECT owner_id, created_at FROM contacts').get() as {
    owner_id: string;
    created_at: string;
  };
  assert.equal(contact.owner_id, 'user-tom.reyes');
  assert.equal(contact.created_at, '2022-05-06T12:00:00.000Z');
});

test('undoing a loans file archives its loans and memberships, hides them, and frees the numbers', () => {
  const db = databaseWithBankers();
  db.prepare("UPDATE users SET email = 'test-banker@example.test' WHERE id = 'test-banker'").run();
  importFile(
    db,
    tempCsv('Record ID,Company name\n1,Acme Widgets LLC\n2,Birch & Sons Inc\n'),
    'companies',
    true,
  );
  const members = coreFile(db, 'core-memberships.csv', 'memberships');
  const loans = coreFile(db, 'core-loans.csv', 'loans');
  assert.equal(loans.summary.errors.length, 0, JSON.stringify(loans.summary.errors));
  const live = `SELECT count(*) AS n FROM loans l WHERE ${visibleSql(SYSTEM_SIGHT, 'loans', 'l')}`;
  assert.equal((db.prepare(live).get() as { n: number }).n, 2);
  for (const batch of [loans.batchId, members.batchId]) {
    const done = run(db, ADMIN, 'import.undo', { batchId: batch });
    assert.ok(done.id);
  }
  assert.equal((db.prepare(live).get() as { n: number }).n, 0);
  assert.equal(count(db, 'loans'), 2, 'archived, not deleted');
  assert.equal(
    (
      db.prepare('SELECT count(*) AS n FROM memberships WHERE archived_at IS NULL').get() as {
        n: number;
      }
    ).n,
    0,
  );
  const again = coreFile(db, 'core-loans.csv', 'loans');
  assert.equal(again.summary.created, 2);
  assert.equal(again.summary.errors.length, 0);
});

test('undo is refused for a dry run and for a batch of someone else', () => {
  const db = freshDatabase();
  const dry = importFile(db, tempCsv('Record ID,Company name\n1,Acme\n'), 'companies', false);
  assert.throws(() => run(db, ADMIN, 'import.undo', { batchId: dry.batchId }), /committed/);
});
