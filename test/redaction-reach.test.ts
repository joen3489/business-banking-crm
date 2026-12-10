import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runImport } from '../src/import/run.ts';
import { ADMIN, BANKER, OTHER_BANKER, addUser, freshDatabase, run } from './helpers.ts';
import { addCompany } from './loan-fixtures.ts';
import { startClient } from './sight-client.ts';

const SSN = '123-45-6789';
const FIXTURES = new URL('./fixtures/import/', import.meta.url).pathname;

function loggedEmail() {
  const db = freshDatabase();
  addUser(db, OTHER_BANKER);
  const company = addCompany(db, 'Acme Bakery LLC');
  const activity = run(db, BANKER, 'activity.log', {
    kind: 'note',
    subject: 'x',
    body: 'y',
    companyId: company,
  }).id;
  db.prepare(
    `INSERT INTO mail_messages (id, internet_message_id, sent_at, from_address, subject, body_text, created_at)
     VALUES ('m1', '<a@b>', '2026-01-01T00:00:00Z', 'pat@x.test', 'Wire details',
             'SSN ${SSN} in the mail', '2026-01-01T00:00:00Z')`,
  ).run();
  db.prepare(
    `UPDATE activities SET kind = 'email', origin = 'outlook', mail_message_id = 'm1',
       subject = 'Wire details', body = 'SSN ${SSN} in the mail' WHERE id = ?`,
  ).run(activity);
  return { db, activity };
}

test('redacting an email activity redacts its stored message, and nothing else may change it', async () => {
  const { db, activity } = loggedEmail();
  const message = () =>
    db.prepare('SELECT subject, body_text FROM mail_messages').get() as {
      subject: string;
      body_text: string;
    };
  assert.throws(() => db.prepare("UPDATE mail_messages SET body_text = 'x'").run(), /append-only/);
  assert.throws(() => db.prepare('DELETE FROM mail_messages').run(), /append-only|FOREIGN/);
  run(db, ADMIN, 'record.redact', {
    recordType: 'activity',
    recordId: activity,
    field: 'body',
    reason: 'SSN',
  });
  assert.equal(message().body_text, '[redacted]');
  assert.equal(message().subject, 'Wire details');
  run(db, ADMIN, 'record.redact', {
    recordType: 'activity',
    recordId: activity,
    field: 'subject',
    reason: 'SSN',
  });
  assert.equal(message().subject, '[redacted]');
  assert.throws(() => db.prepare("UPDATE mail_messages SET body_text = 'x'").run(), /append-only/);
  assert.throws(
    () => db.prepare("UPDATE mail_messages SET from_address = 'x'").run(),
    /append-only/,
  );
  const client = await startClient(db);
  try {
    const page = await client.get(ADMIN, `/activities/${activity}/message`);
    assert.equal(page.status, 200);
    assert.ok(!page.text.includes(SSN));
    assert.equal((await client.get(OTHER_BANKER, `/activities/${activity}/message`)).status, 404);
  } finally {
    client.close();
  }
});

test('redacting a contact title removes it from the import payload', () => {
  const db = freshDatabase();
  const reportDir = mkdtempSync(join(tmpdir(), 'crm-redact-'));
  for (const kind of ['companies', 'contacts'] as const) {
    const file = `${FIXTURES}hubspot-${kind}.csv`;
    runImport(db, { system: 'hubspot', kind, file, commit: true, actor: ADMIN.id, reportDir });
  }
  const contact = db.prepare("SELECT id, title FROM contacts WHERE title <> ''").get() as {
    id: string;
    title: string;
  };
  const holds = () =>
    (
      db
        .prepare('SELECT count(*) AS n FROM source_records WHERE record_id = ? AND payload LIKE ?')
        .get(contact.id, `%${contact.title}%`) as { n: number }
    ).n;
  assert.equal(holds(), 1);
  assert.throws(
    () =>
      db.prepare("UPDATE source_records SET payload = '{}' WHERE record_id = ?").run(contact.id),
    /append-only/,
  );
  run(db, ADMIN, 'record.redact', {
    recordType: 'contact',
    recordId: contact.id,
    field: 'title',
    reason: 'r',
  });
  assert.equal(holds(), 0);
  const payload = db
    .prepare('SELECT payload FROM source_records WHERE record_id = ?')
    .get(contact.id) as { payload: string };
  assert.equal((JSON.parse(payload.payload) as Record<string, string>)['Job title'], '[redacted]');
  assert.throws(
    () =>
      db.prepare("UPDATE source_records SET payload = '{}' WHERE record_id = ?").run(contact.id),
    /append-only/,
  );
});

test('redacting a non-text custom value clears it and the pages still render', async () => {
  const db = freshDatabase();
  const company = addCompany(db, 'Acme Bakery LLC');
  const number = run(db, ADMIN, 'customField.create', {
    object: 'company',
    label: 'Employees',
    kind: 'number',
    showInList: true,
  }).id;
  const text = run(db, ADMIN, 'customField.create', {
    object: 'company',
    label: 'Remarks',
    kind: 'text',
  }).id;
  run(db, BANKER, 'customValue.set', { fieldId: number, recordId: company, value: '42' });
  run(db, BANKER, 'customValue.set', { fieldId: text, recordId: company, value: 'secret' });
  for (const field of [number, text]) {
    run(db, ADMIN, 'record.redact', {
      recordType: 'custom_value',
      recordId: company,
      field,
      reason: 'r',
    });
  }
  const left = db.prepare('SELECT field_id, value FROM custom_values').all();
  assert.deepEqual(JSON.parse(JSON.stringify(left)), [{ field_id: text, value: '[redacted]' }]);
  const client = await startClient(db);
  try {
    for (const path of [`/companies/${company}`, '/companies', '/companies.csv']) {
      const page = await client.get(ADMIN, path);
      assert.ok(page.status === 200 || page.status === 404, `${path} ${page.status}`);
      assert.ok(!page.text.includes('[redacted]]'));
    }
    assert.equal((await client.get(ADMIN, `/companies/${company}`)).status, 200);
  } finally {
    client.close();
  }
});
