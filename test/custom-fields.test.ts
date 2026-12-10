import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import { customFields } from '../src/domain/custom-fields.ts';
import { parseDefinition } from '../src/reports/builder-definition.ts';
import { runBuilder } from '../src/reports/builder-sql.ts';
import { csvRows } from '../src/reports/table.ts';
import { runImport } from '../src/import/run.ts';
import { addContact } from './deal-helpers.ts';
import { ADMIN, ANALYST, BANKER, MANAGER, freshDatabase, run, statusOf } from './helpers.ts';

function addField(db: DatabaseSync, label: string, kind: string, object = 'contact') {
  const created = run(db, ADMIN, 'customField.create', { object, label, kind });
  return created.id;
}

function setValue(db: DatabaseSync, fieldId: string, recordId: string, value: unknown) {
  return run(db, BANKER, 'customValue.setMany', {
    object: 'contact',
    recordId,
    values: [{ fieldId, value }],
  });
}

function storedValue(db: DatabaseSync, fieldId: string, recordId: string) {
  const row = db
    .prepare('SELECT value FROM custom_values WHERE field_id = ? AND record_id = ?')
    .get(fieldId, recordId) as { value: string } | undefined;
  return row?.value ?? null;
}

test('only admins define fields; a field gets a key and, for choices, its own list', () => {
  const db = freshDatabase();
  for (const actor of [MANAGER, BANKER, ANALYST]) {
    assert.equal(
      statusOf(() =>
        run(db, actor, 'customField.create', { object: 'contact', label: 'X', kind: 'text' }),
      ),
      403,
    );
  }
  const id = addField(db, 'Broker license state', 'choice');
  const [field] = customFields(db, 'contact');
  assert.equal(field?.id, id);
  assert.equal(field?.key, 'broker_license_state');
  assert.equal(field?.choice_list, 'custom:contact:broker_license_state');
  assert.equal(
    statusOf(() => addField(db, 'broker license state', 'text')),
    409,
  );
  run(db, ADMIN, 'choice.add', { list: field?.choice_list, label: 'Texas' });
  assert.equal(
    statusOf(() => run(db, ADMIN, 'choice.add', { list: 'custom:contact:nope', label: 'A' })),
    404,
  );
});

test('relabel, move, archive and restore change the definition, versioned and admin-only', () => {
  const db = freshDatabase();
  const first = addField(db, 'First', 'text');
  const second = addField(db, 'Second', 'text');
  run(db, ADMIN, 'customField.move', { id: second, direction: 'up' }, 1);
  assert.deepEqual(
    customFields(db, 'contact').map((field) => field.label),
    ['Second', 'First'],
  );
  assert.equal(
    statusOf(() => run(db, ADMIN, 'customField.move', { id: second, direction: 'up' }, 2)),
    409,
  );
  run(db, ADMIN, 'customField.relabel', { id: first, label: 'Primary', required: true }, 2);
  const renamed = customFields(db, 'contact').find((field) => field.id === first);
  assert.equal(renamed?.label, 'Primary');
  assert.equal(renamed?.key, 'first');
  assert.equal(renamed?.required, 1);
  assert.equal(
    statusOf(() => run(db, BANKER, 'customField.archive', { id: first }, 3)),
    403,
  );
  run(db, ADMIN, 'customField.archive', { id: first }, 3);
  assert.equal(customFields(db, 'contact').length, 1);
  run(db, ADMIN, 'customField.restore', { id: first }, 4);
  assert.equal(customFields(db, 'contact').length, 2);
});

test('each kind validates and stores its canonical text; empty clears', () => {
  const db = freshDatabase();
  const contact = addContact(db);
  const kinds = ['text', 'number', 'money', 'date', 'yes_no', 'user', 'long_text'];
  const ids = Object.fromEntries(kinds.map((kind) => [kind, addField(db, `F ${kind}`, kind)]));
  const fieldId = (kind: string) => ids[kind] ?? '';
  setValue(db, fieldId('text'), contact, '  hello ');
  assert.equal(storedValue(db, fieldId('text'), contact), 'hello');
  setValue(db, fieldId('number'), contact, '3.50');
  assert.equal(storedValue(db, fieldId('number'), contact), '3.5');
  setValue(db, fieldId('money'), contact, 125050);
  assert.equal(storedValue(db, fieldId('money'), contact), '125050');
  setValue(db, fieldId('date'), contact, '2027-02-03');
  setValue(db, fieldId('yes_no'), contact, 'Yes');
  assert.equal(storedValue(db, fieldId('yes_no'), contact), '1');
  setValue(db, fieldId('user'), contact, BANKER.id);
  const bad: [string, unknown][] = [
    ['number', 'abc'],
    ['money', '12.5'],
    ['date', '2027-02-30'],
    ['yes_no', 'maybe'],
    ['user', 'nobody'],
    ['text', 'x'.repeat(201)],
  ];
  for (const [kind, value] of bad) {
    assert.equal(
      statusOf(() => setValue(db, fieldId(kind), contact, value)),
      400,
      kind,
    );
  }
  setValue(db, fieldId('text'), contact, '');
  assert.equal(storedValue(db, fieldId('text'), contact), null);
});

test('customValue.set is versioned; analysts and missing records are refused', () => {
  const db = freshDatabase();
  const contact = addContact(db);
  const field = addField(db, 'Region', 'text');
  const input = { fieldId: field, recordId: contact, value: 'West' };
  assert.equal(
    statusOf(() => run(db, ANALYST, 'customValue.set', input)),
    403,
  );
  assert.equal(
    statusOf(() => run(db, BANKER, 'customValue.set', { ...input, recordId: 'missing' })),
    404,
  );
  const first = run(db, BANKER, 'customValue.set', input);
  assert.equal(first.version, 1);
  assert.equal(
    statusOf(() => run(db, BANKER, 'customValue.set', { ...input, value: 'East' })),
    400,
  );
  const second = run(db, BANKER, 'customValue.set', { ...input, value: 'East' }, 1);
  assert.equal(second.version, 2);
  assert.equal(
    statusOf(() => run(db, BANKER, 'customValue.set', { ...input, value: 'North' }, 1)),
    409,
  );
});

test('a choice value must be active, unless the record already holds it', () => {
  const db = freshDatabase();
  const [one, two] = [addContact(db, 'One'), addContact(db, 'Two')];
  const id = addField(db, 'Region', 'choice');
  const list = 'custom:contact:region';
  run(db, ADMIN, 'choice.add', { list, label: 'West' });
  run(db, ADMIN, 'choice.add', { list, label: 'East' });
  assert.equal(
    statusOf(() => setValue(db, id, one, 'north')),
    400,
  );
  setValue(db, id, one, 'west');
  const west = db
    .prepare("SELECT id FROM choice_values WHERE list = ? AND value = 'west'")
    .get(list) as { id: string };
  run(db, ADMIN, 'choice.archive', { id: west.id }, 1);
  assert.equal(
    statusOf(() => setValue(db, id, two, 'west')),
    400,
  );
  assert.equal(setValue(db, id, one, 'west').version, 0);
  setValue(db, id, one, 'east');
  assert.equal(storedValue(db, id, one), 'east');
});

test('values show in the record Changes history, and survive archiving the field', () => {
  const db = freshDatabase();
  const contact = addContact(db);
  const id = addField(db, 'Broker license state', 'choice');
  const list = 'custom:contact:broker_license_state';
  run(db, ADMIN, 'choice.add', { list, label: 'TX' });
  run(db, ADMIN, 'choice.add', { list, label: 'OK' });
  setValue(db, id, contact, 'tx');
  setValue(db, id, contact, 'ok');
  run(db, ADMIN, 'customField.archive', { id }, 1);
  assert.equal(storedValue(db, id, contact), 'ok');
  assert.equal(
    statusOf(() => setValue(db, id, contact, 'tx')),
    409,
  );
  const audit = db
    .prepare(
      "SELECT before_json, after_json FROM audit_log WHERE command = 'customValue.setMany' ORDER BY id",
    )
    .all() as { before_json: string; after_json: string }[];
  assert.equal(audit.length, 2);
  assert.deepEqual(JSON.parse(audit[1]?.before_json ?? ''), { [`custom:${id}`]: 'tx' });
  assert.deepEqual(JSON.parse(audit[1]?.after_json ?? ''), { [`custom:${id}`]: 'ok' });
});

function reportOn(db: DatabaseSync, id: string, filter: Record<string, string>) {
  return runBuilder(
    db,
    parseDefinition({
      schemaVersion: 1,
      object: 'contacts',
      columns: ['name', `custom:${id}`],
      filters: [{ field: `custom:${id}`, ...filter }],
    }),
  );
}

test('custom fields are report columns and filters (range, contains, equals)', () => {
  const db = freshDatabase();
  const [pat, sam] = [addContact(db, 'Pat'), addContact(db, 'Sam')];
  const note = addField(db, 'Referral note', 'text');
  const limit = addField(db, 'Credit line', 'money');
  const state = addField(db, 'Region', 'choice');
  run(db, ADMIN, 'choice.add', { list: 'custom:contact:region', label: 'West' });
  setValue(db, note, pat, 'met at the expo');
  setValue(db, note, sam, 'cold call');
  setValue(db, limit, pat, 500000);
  setValue(db, limit, sam, 1500000);
  setValue(db, state, sam, 'west');
  const contains = reportOn(db, note, { op: 'contains', value: 'EXPO' });
  assert.deepEqual(
    csvRows(contains)
      .slice(1)
      .map((row) => row[0]),
    ['Pat'],
  );
  const range = reportOn(db, limit, { op: 'gte', value: '10000' });
  assert.deepEqual(
    csvRows(range)
      .slice(1)
      .map((row) => row[0]),
    ['Sam'],
  );
  const equals = reportOn(db, state, { op: 'eq', value: 'west' });
  assert.deepEqual(csvRows(equals).slice(1), [['Sam', 'West']]);
  assert.equal(
    statusOf(() => reportOn(db, '00000000-0000-4000-8000-000000000000', { op: 'eq', value: 'x' })),
    400,
  );
});

test('an import column that names a field fills it; a bad value is a row error', () => {
  const db = freshDatabase();
  const note = addField(db, 'Referral note', 'text');
  const since = addField(db, 'Client since', 'date');
  const directory = mkdtempSync(join(tmpdir(), 'crm-custom-'));
  const file = join(directory, 'contacts.csv');
  const header = 'Record ID,First name,Last name,Email,Referral note,Client since';
  const good = `${header}\n301,Ann,Lee,ann@x.test,met at expo,2025-03-04\n`;
  writeFileSync(file, good);
  const options = {
    system: 'hubspot',
    kind: 'contacts',
    file,
    actor: ADMIN.id,
    reportDir: directory,
  };
  const dry = runImport(db, { ...options, commit: false } as never);
  assert.deepEqual(dry.summary.droppedColumns, []);
  const done = runImport(db, { ...options, commit: true } as never);
  assert.equal(done.summary.created, 1);
  const contact = db.prepare('SELECT id FROM contacts').get() as { id: string };
  assert.equal(storedValue(db, note, contact.id), 'met at expo');
  assert.equal(storedValue(db, since, contact.id), '2025-03-04');
  writeFileSync(file, `${header}\n302,Bo,Kim,bo@x.test,hi,not a date\n`);
  const failed = runImport(db, { ...options, commit: false } as never);
  assert.equal(failed.summary.errors.length, 1);
  assert.match(failed.summary.errors[0]?.message ?? '', /Client since/);
});
