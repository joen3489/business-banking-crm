import assert from 'node:assert/strict';
import { test } from 'node:test';
import { COMPANY_MOVES, CONTACT_MOVES, moveName } from '../src/commands/merge-moves.ts';
import { freshDatabase } from './helpers.ts';

/** The merged record points at its survivor; nothing else may be left unhandled. */
const SELF = ['companies.merged_into_id', 'contacts.merged_into_id'];
/** Tables that name a record by id and kind instead of a foreign key, and what a merge does with each. */
const POLYMORPHIC: Record<string, string> = {
  audit_log: 'history: stays on the record it was written for',
  audit_redactions: 'history: stays with the audit row it redacts',
  record_views: 'history: who opened the record, stays with the record it was written for',
  source_records: 'moved: the move list names it',
  custom_values: 'moved: the move list names it',
  record_folders: 'moved: the move list names it',
  favorites: 'moved: the move list names it',
  custom_fields: 'a kind of field, not a record link',
  merges: 'the merge record itself',
};

type Column = { name: string };

function referencing(parent: string): string[] {
  const db = freshDatabase();
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all() as { name: string }[];
  const found: string[] = [];
  for (const { name } of tables) {
    const keys = db.prepare(`PRAGMA foreign_key_list(${name})`).all() as {
      table: string;
      from: string;
    }[];
    found.push(...keys.filter((key) => key.table === parent).map((key) => `${name}.${key.from}`));
  }
  return found;
}

test('every table that references a company is moved by company.merge', () => {
  const handled = COMPANY_MOVES.map(moveName);
  const missing = referencing('companies').filter(
    (column) => !handled.includes(column) && !SELF.includes(column),
  );
  assert.deepEqual(missing, [], 'add these to COMPANY_MOVES in src/commands/merge-moves.ts');
});

test('every table that references a contact is moved by contact.merge', () => {
  const handled = CONTACT_MOVES.map(moveName);
  const missing = referencing('contacts').filter(
    (column) => !handled.includes(column) && !SELF.includes(column),
  );
  assert.deepEqual(missing, [], 'add these to CONTACT_MOVES in src/commands/merge-moves.ts');
});

test('every move names a real column', () => {
  const db = freshDatabase();
  for (const move of [...COMPANY_MOVES, ...CONTACT_MOVES]) {
    const columns = (db.prepare(`PRAGMA table_info(${move.table})`).all() as Column[]).map(
      (column) => column.name,
    );
    for (const name of [move.column, ...(move.key ?? ['id'])]) {
      assert.ok(columns.includes(name), `${move.table}.${name}`);
    }
  }
});

test('a new table that names records by id and kind is looked at before it ships', () => {
  const db = freshDatabase();
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all() as { name: string }[];
  const found = tables
    .filter(({ name }) =>
      (db.prepare(`PRAGMA table_info(${name})`).all() as Column[]).some((column) =>
        ['record_id', 'record_type'].includes(column.name),
      ),
    )
    .map(({ name }) => name)
    .sort();
  const expected = Object.keys(POLYMORPHIC)
    .filter((name) => !['custom_fields'].includes(name))
    .sort();
  assert.deepEqual(found, expected);
});
