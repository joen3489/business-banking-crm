import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../src/auth/actor.ts';
import { createSession, findSession } from '../src/auth/sessions.ts';
import { createApp } from '../src/http/app.ts';
import { addContact } from './deal-helpers.ts';
import { ADMIN, ANALYST, BANKER, MANAGER, freshDatabase, run } from './helpers.ts';

type Harness = { db: DatabaseSync; server: Server; base: string };

async function start(): Promise<Harness> {
  const db = freshDatabase();
  const server = createApp(db, 'entra', {
    entra: { tenantId: 'a', clientId: 'b', clientSecret: 'c', publicOrigin: 'http://x.test' },
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { db, server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

function client(harness: Harness, actor: Actor) {
  const token = createSession(harness.db, actor.id);
  const csrf = findSession(harness.db, token)?.csrfToken ?? '';
  const headers = { cookie: `crm_session=${token}` };
  return {
    get: (path: string) => fetch(`${harness.base}${path}`, { headers, redirect: 'manual' }),
    post: (path: string, fields: Record<string, string>) =>
      fetch(`${harness.base}${path}`, {
        method: 'POST',
        redirect: 'manual',
        headers: {
          ...headers,
          'content-type': 'application/x-www-form-urlencoded',
          'sec-fetch-site': 'same-origin',
        },
        body: new URLSearchParams({ _csrf: csrf, idempotencyKey: crypto.randomUUID(), ...fields }),
      }),
  };
}

test('the Custom fields page is admin-only and adds, renames and archives a field', async () => {
  const harness = await start();
  try {
    const admin = client(harness, ADMIN);
    assert.equal((await client(harness, MANAGER).get('/admin/custom-fields')).status, 403);
    assert.equal((await client(harness, BANKER).post('/admin/custom-fields', {})).status, 403);
    const added = await admin.post('/admin/custom-fields', {
      object: 'contact',
      label: 'Broker license state',
      kind: 'choice',
      helpText: 'Where the broker is licensed',
    });
    assert.equal(added.status, 303);
    const page = await (await admin.get('/admin/custom-fields')).text();
    assert.match(page, /Broker license state/);
    assert.match(page, /Edit its choices/);
    const choices = await (await admin.get('/admin/choices')).text();
    assert.match(choices, /Contacts: Broker license state/);
    const field = harness.db.prepare('SELECT id FROM custom_fields').get() as { id: string };
    await admin.post(`/admin/custom-fields/${field.id}/relabel`, {
      label: 'License state',
      expectedVersion: '1',
    });
    assert.match(await (await admin.get('/admin/custom-fields')).text(), /License state/);
    await admin.post(`/admin/custom-fields/${field.id}/archive`, { expectedVersion: '2' });
    assert.match(await (await admin.get('/admin/custom-fields')).text(), /Archived/);
  } finally {
    harness.server.close();
  }
});

test('a banker fills a custom field on a contact page; history shows the change; analysts see no form', async () => {
  const harness = await start();
  try {
    const { db } = harness;
    const contact = addContact(db);
    const state = run(db, ADMIN, 'customField.create', {
      object: 'contact',
      label: 'Broker license state',
      kind: 'choice',
      required: true,
    });
    run(db, ADMIN, 'customField.create', {
      object: 'contact',
      label: 'Credit line',
      kind: 'money',
    });
    for (const label of ['TX', 'OK']) {
      run(db, ADMIN, 'choice.add', { list: 'custom:contact:broker_license_state', label });
    }
    const banker = client(harness, BANKER);
    const empty = await (await banker.get(`/contacts/${contact}`)).text();
    assert.match(empty, /More details/);
    assert.match(empty, /Needed/);
    const fields = db.prepare('SELECT id, key FROM custom_fields').all() as {
      id: string;
      key: string;
    }[];
    const idOf = (key: string) => fields.find((field) => field.key === key)?.id ?? '';
    const save = (value: string, version: string) =>
      banker.post(`/custom-values/contact/${contact}`, {
        [`cf_${state.id}`]: value,
        [`cfv_${state.id}`]: version,
        [`cf_${idOf('credit_line')}`]: '1,250.00',
        [`cfv_${idOf('credit_line')}`]: version,
      });
    assert.equal((await save('tx', '0')).status, 303);
    assert.equal((await save('ok', '1')).status, 303);
    const filled = await (await banker.get(`/contacts/${contact}`)).text();
    assert.match(filled, /OK/);
    assert.match(filled, /\$1,250(?!\.)/);
    assert.match(filled, /Broker license state: TX → OK/);
    const stale = await save('tx', '1');
    assert.equal(stale.status, 409);
    const analyst = client(harness, ANALYST);
    assert.equal((await analyst.post(`/custom-values/contact/${contact}`, {})).status, 403);
    const readOnly = await (await analyst.get(`/contacts/${contact}`)).text();
    assert.match(readOnly, /More details/);
    assert.doesNotMatch(readOnly, /Edit more details/);
  } finally {
    harness.server.close();
  }
});

test('the report builder offers a custom field as a column and filters on it', async () => {
  const harness = await start();
  try {
    const { db } = harness;
    const contact = addContact(db);
    const field = run(db, ADMIN, 'customField.create', {
      object: 'contact',
      label: 'Referral note',
      kind: 'text',
    });
    run(db, BANKER, 'customValue.set', { fieldId: field.id, recordId: contact, value: 'expo' });
    const admin = client(harness, ADMIN);
    const key = `custom:${field.id}`;
    const query = new URLSearchParams({
      object: 'contacts',
      col: key,
      f0field: key,
      f0op: 'contains',
      f0value: 'exp',
    });
    const page = await (await admin.get(`/reports/builder?${query}`)).text();
    assert.match(page, /Referral note/);
    assert.match(page, />expo</);
  } finally {
    harness.server.close();
  }
});
