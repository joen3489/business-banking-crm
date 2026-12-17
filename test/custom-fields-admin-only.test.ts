import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Actor } from '../src/auth/actor.ts';
import { roleFromClaims } from '../src/auth/entra.ts';
import { ADMIN, BANKER, MANAGER, addUser, freshDatabase, run, statusOf } from './helpers.ts';
import { startClient } from './sight-client.ts';
import { crawl } from './sight-harness.ts';

const DEFINING = [
  'customField.create',
  'customField.relabel',
  'customField.move',
  'customField.archive',
  'customField.restore',
  'customField.delete',
  'choice.add',
  'choice.relabel',
  'choice.move',
  'choice.archive',
  'choice.restore',
];

test('a manager may not define, change, reorder or archive custom fields or choice lists', () => {
  const db = freshDatabase();
  for (const command of DEFINING) {
    assert.equal(
      statusOf(() => run(db, MANAGER, command, {})),
      403,
      command,
    );
  }
  const field = run(db, ADMIN, 'customField.create', {
    object: 'contact',
    label: 'Broker license',
    kind: 'text',
  }).id;
  run(db, ADMIN, 'customField.relabel', { id: field, label: 'Broker licence' }, 1);
  run(db, ADMIN, 'customField.archive', { id: field }, 2);
  run(db, ADMIN, 'customField.restore', { id: field }, 3);
  run(db, ADMIN, 'choice.add', { list: 'deal_role', label: 'Loan Officer' });
});

test('a manager still fills in custom values on records', () => {
  const db = freshDatabase();
  const field = run(db, ADMIN, 'customField.create', {
    object: 'contact',
    label: 'Broker license',
    kind: 'text',
  }).id;
  const contact = run(db, BANKER, 'contact.create', { firstName: 'Dana', lastName: 'Ruiz' }).id;
  run(db, MANAGER, 'customValue.setMany', {
    object: 'contact',
    recordId: contact,
    values: [{ fieldId: field, value: 'CA-123' }],
  });
  const stored = db.prepare('SELECT value FROM custom_values WHERE field_id = ?').get(field) as {
    value: string;
  };
  assert.equal(stored.value, 'CA-123');
});

test('managers see no edit controls for custom fields; admins do', async () => {
  const db = freshDatabase();
  const paths = ['/admin/custom-fields', '/admin/choices', '/admin/pipelines', '/settings'];
  const manager = await crawl(db, MANAGER, paths);
  assert.equal(manager['/admin/custom-fields']?.status, 403);
  assert.equal(manager['/admin/choices']?.status, 403);
  assert.equal(manager['/admin/pipelines']?.status, 200);
  for (const path of ['/admin/pipelines', '/settings']) {
    const text = String(manager[path]?.text);
    assert.doesNotMatch(text, /href="\/admin\/custom-fields"/, path);
    assert.doesNotMatch(text, /href="\/admin\/choices"/, path);
  }
  const admin = await crawl(db, ADMIN, paths);
  assert.equal(admin['/admin/custom-fields']?.status, 200);
  assert.match(String(admin['/admin/pipelines']?.text), /Custom fields settings/);
  const client = await startClient(db);
  try {
    const refused = await client.post(MANAGER, '/admin/custom-fields', {
      object: 'contact',
      label: 'Sneaky',
      kind: 'text',
    });
    assert.equal(refused.status, 403);
  } finally {
    client.close();
  }
});

test('one role per person: holding Manager and Admin together signs in as admin, who may edit fields', () => {
  assert.equal(roleFromClaims(['CRM.Manager', 'CRM.Admin']), 'admin');
  assert.equal(roleFromClaims(['CRM.Admin', 'CRM.Manager']), 'admin');
  const db = freshDatabase();
  const both: Actor = { id: 'manager-and-admin', name: 'Morgan Both', role: 'admin' };
  addUser(db, both);
  const created = run(db, both, 'customField.create', {
    object: 'deal',
    label: 'Board date',
    kind: 'date',
  });
  assert.equal(created.version, 1);
  run(db, both, 'concentrationLimit.set', {
    dimension: 'industry',
    groupKey: '23',
    limitCents: 100_000,
  });
});
