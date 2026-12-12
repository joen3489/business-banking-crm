import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createSession } from '../src/auth/sessions.ts';
import { createApp } from '../src/http/app.ts';
import { runImport } from '../src/import/run.ts';
import { ADMIN, ANALYST, MANAGER, freshDatabase } from './helpers.ts';

const FIXTURES = new URL('./fixtures/import/', import.meta.url).pathname;

async function fetchAs(actor: typeof ADMIN, pathFor: (batchId: string) => string) {
  const db = freshDatabase();
  const result = runImport(db, {
    system: 'hubspot',
    kind: 'companies',
    file: FIXTURES + 'hubspot-companies.csv',
    commit: false,
    actor: ADMIN.id,
    reportDir: mkdtempSync(join(tmpdir(), 'crm-import-')),
  });
  const token = createSession(db, actor.id);
  const server: Server = createApp(db, 'entra', {
    entra: { tenantId: 'a', clientId: 'b', clientSecret: 'c', publicOrigin: 'http://x.test' },
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const port = (server.address() as AddressInfo).port;
    const response = await fetch(`http://127.0.0.1:${port}${pathFor(result.batchId)}`, {
      headers: { cookie: `crm_session=${token}` },
    });
    return { status: response.status, body: await response.text() };
  } finally {
    server.close();
  }
}

test('admins see the batch list and a detail page with duplicates and dropped columns', async () => {
  const list = await fetchAs(ADMIN, () => '/admin/imports');
  assert.equal(list.status, 200);
  assert.match(list.body, /hubspot-companies\.csv/);
  const detail = await fetchAs(ADMIN, (id) => `/admin/imports/${id}`);
  assert.equal(detail.status, 200);
  assert.match(detail.body, /Duplicates/);
  assert.match(detail.body, /Tax ID/);
  assert.match(detail.body, /ACME widgets llc/);
});

test('analysts and managers get 403 on the import pages', async () => {
  for (const actor of [ANALYST, MANAGER]) {
    assert.equal((await fetchAs(actor, () => '/admin/imports')).status, 403);
    assert.equal((await fetchAs(actor, (id) => `/admin/imports/${id}`)).status, 403);
  }
});

test('an unknown batch is a 404', async () => {
  assert.equal((await fetchAs(ADMIN, () => '/admin/imports/nope')).status, 404);
});
