import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../src/auth/actor.ts';
import { createSession, findSession } from '../src/auth/sessions.ts';
import { createApp } from '../src/http/app.ts';
import { ADMIN, ANALYST, BANKER, MANAGER, freshDatabase, run, statusOf } from './helpers.ts';

const importDir = mkdtempSync(join(tmpdir(), 'crm-uploads-'));
const saved = process.env.CRM_IMPORT_DIR;
process.env.CRM_IMPORT_DIR = importDir;
after(() => {
  process.env.CRM_IMPORT_DIR = saved ?? '';
});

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
  const headers = {
    cookie: `crm_session=${token}`,
    'sec-fetch-site': 'same-origin',
    connection: 'close',
  };
  const call = (path: string, init: RequestInit) =>
    fetch(`${harness.base}${path}`, { redirect: 'manual', ...init, headers });
  return {
    get: (path: string) => call(path, {}),
    post: (path: string, fields: Record<string, string> = {}) =>
      call(path, {
        method: 'POST',
        body: new URLSearchParams({ _csrf: csrf, idempotencyKey: crypto.randomUUID(), ...fields }),
      }),
    upload: (kind: string, text: string, name = 'companies.csv') => {
      const form = new FormData();
      form.set('_csrf', csrf);
      form.set('kind', kind);
      form.set('file', new Blob([text]), name);
      return call('/admin/imports/upload', { method: 'POST', body: form });
    },
  };
}

const COMPANIES = 'Record ID,Company name\n1,Acme Widgets LLC\n2,Birch & Sons Inc\n';

async function dryRun(harness: Harness, text = COMPANIES) {
  const reply = await client(harness, ADMIN).upload('companies', text);
  assert.equal(reply.status, 303);
  return (reply.headers.get('location') ?? '').split('?')[0]?.split('/').pop() ?? '';
}

function companyCount(db: DatabaseSync): number {
  return (db.prepare('SELECT count(*) AS n FROM companies').get() as { n: number }).n;
}

test('an upload is a dry run, then a commit creates the records and deletes the file', async () => {
  const harness = await start();
  try {
    const batchId = await dryRun(harness);
    assert.equal(companyCount(harness.db), 0);
    const admin = client(harness, ADMIN);
    const page = await (await admin.get(`/admin/imports/${batchId}`)).text();
    assert.match(page, /Commit this import/);
    assert.match(page, /This will save 2 new records/);
    const stored = (
      harness.db.prepare('SELECT stored_path FROM import_uploads').get() as {
        stored_path: string;
      }
    ).stored_path;
    assert.ok(existsSync(stored));
    const commit = await admin.post(`/admin/imports/${batchId}/commit`);
    assert.equal(commit.status, 303);
    assert.match(commit.headers.get('location') ?? '', /notice=committed/);
    assert.equal(companyCount(harness.db), 2);
    assert.equal(existsSync(stored), false);
    const actor = harness.db
      .prepare("SELECT actor_id FROM audit_log WHERE command = 'import.row' LIMIT 1")
      .get() as { actor_id: string };
    assert.equal(actor.actor_id, `import:${ADMIN.id}`);
    const name = harness.db.prepare('SELECT display_name FROM users WHERE id = ?').get(ADMIN.id);
    const csv = await (await admin.get('/admin/audit.csv')).text();
    assert.match(csv, new RegExp(`Import by ${String(name?.display_name)}`));
    const again = await admin.post(`/admin/imports/${batchId}/commit`);
    assert.equal(again.status, 409);
  } finally {
    harness.server.closeAllConnections();
    harness.server.close();
  }
});

test('a changed file or mapping is refused at commit and asks for a fresh dry run', async () => {
  const harness = await start();
  try {
    const admin = client(harness, ADMIN);
    const batchId = await dryRun(harness);
    const stored = (
      harness.db.prepare('SELECT stored_path FROM import_uploads').get() as {
        stored_path: string;
      }
    ).stored_path;
    writeFileSync(stored, `${COMPANIES}3,Cedar Mill Inc\n`);
    const refused = await admin.post(`/admin/imports/${batchId}/commit`);
    assert.equal(refused.status, 409);
    assert.match(await refused.text(), /changed since the dry run/);
    assert.equal(companyCount(harness.db), 0);
    const second = await dryRun(harness);
    run(harness.db, ADMIN, 'importMapping.set', {
      kind: 'product',
      sourceValue: 'Anything',
      target: 'other',
    });
    const mapped = await admin.post(`/admin/imports/${second}/commit`);
    assert.equal(mapped.status, 409);
    assert.equal(companyCount(harness.db), 0);
  } finally {
    harness.server.closeAllConnections();
    harness.server.close();
  }
});

test('rows with problems show their key and name, and the failed rows download', async () => {
  const harness = await start();
  try {
    const admin = client(harness, ADMIN);
    const batchId = await dryRun(harness, 'Record ID,Company name\n1,Acme\n2,\n');
    const page = await (await admin.get(`/admin/imports/${batchId}`)).text();
    assert.match(page, /Missing Company name/);
    assert.match(page, /Leave out the refused rows/);
    assert.doesNotMatch(page, /Commit this import/);
    const csv = await admin.get(`/admin/imports/${batchId}/failed-rows`);
    assert.equal(csv.status, 200);
    assert.match(await csv.text(), /Missing Company name/);
  } finally {
    harness.server.closeAllConnections();
    harness.server.close();
  }
});

test('an oversize or empty upload is refused and leaves nothing behind', async () => {
  const harness = await start();
  try {
    const admin = client(harness, ADMIN);
    const big = await admin.upload('companies', 'a'.repeat(10 * 1024 * 1024 + 10));
    assert.equal(big.status, 413);
    const empty = await admin.upload('companies', '');
    assert.equal(empty.status, 400);
    assert.equal(harness.db.prepare('SELECT count(*) AS n FROM import_uploads').get()?.n, 0);
  } finally {
    harness.server.closeAllConnections();
    harness.server.close();
  }
});

async function committed(harness: Harness, text = COMPANIES): Promise<string> {
  const batchId = await dryRun(harness, text);
  const reply = await client(harness, ADMIN).post(`/admin/imports/${batchId}/commit`);
  return (reply.headers.get('location') ?? '').split('?')[0]?.split('/').pop() ?? '';
}

test('undo archives what the batch created, with audit entries and the reason', async () => {
  const harness = await start();
  try {
    const batchId = await committed(harness);
    const admin = client(harness, ADMIN);
    const page = await (await admin.get(`/admin/imports/${batchId}`)).text();
    assert.match(page, /Undo this import/);
    const reply = await admin.post(`/admin/imports/${batchId}/undo`);
    assert.equal(reply.status, 303);
    assert.match(reply.headers.get('location') ?? '', /notice=undone/);
    assert.equal(
      harness.db.prepare('SELECT count(*) AS n FROM companies WHERE archived_at IS NULL').get()?.n,
      0,
    );
    const audit = harness.db
      .prepare(
        "SELECT after_json FROM audit_log WHERE command = 'import.undo' AND record_type = 'company'",
      )
      .all() as { after_json: string }[];
    assert.equal(audit.length, 2);
    assert.match(audit[0]?.after_json ?? '', /Undo of import companies\.csv/);
    const again = await admin.post(`/admin/imports/${batchId}/undo`);
    assert.equal(again.status, 409);
    const fresh = await committed(harness);
    assert.notEqual(fresh, batchId, 'the same file imports again after an undo');
    assert.equal(companyCount(harness.db), 4);
  } finally {
    harness.server.closeAllConnections();
    harness.server.close();
  }
});

test('undo is refused, naming the records, when a person changed one or added work to it', async () => {
  const harness = await start();
  try {
    const batchId = await committed(harness);
    const company = harness.db
      .prepare("SELECT id, version FROM companies WHERE legal_name = 'Acme Widgets LLC'")
      .get() as { id: string; version: number };
    run(
      harness.db,
      MANAGER,
      'company.setOwner',
      { id: company.id, ownerId: BANKER.id },
      company.version,
    );
    const other = harness.db
      .prepare("SELECT id FROM companies WHERE legal_name = 'Birch & Sons Inc'")
      .get() as { id: string };
    run(harness.db, BANKER, 'task.create', {
      title: 'Call Birch',
      type: 'call',
      ownerId: BANKER.id,
      companyId: other.id,
    });
    const reply = await client(harness, ADMIN).post(`/admin/imports/${batchId}/undo`);
    assert.equal(reply.status, 409);
    const body = await reply.text();
    assert.match(body, /Acme Widgets LLC \(company\): changed by a person/);
    assert.match(body, /Birch &amp; Sons Inc \(company\): has a task added by someone else/);
    assert.equal(companyCount(harness.db), 2);
    assert.equal(
      harness.db.prepare('SELECT count(*) AS n FROM companies WHERE archived_at IS NOT NULL').get()
        ?.n,
      0,
    );
  } finally {
    harness.server.closeAllConnections();
    harness.server.close();
  }
});

test('the batch list hides enrichment lookups until asked', async () => {
  const harness = await start();
  try {
    harness.db
      .prepare(
        `INSERT INTO import_batches (id, label, source_dir_name, started_at, status, actor_id)
         VALUES (?, 'Apollo company lookup', 'enrichment', ?, 'committed', ?)`,
      )
      .run(crypto.randomUUID(), new Date().toISOString(), ADMIN.id);
    await committed(harness);
    const admin = client(harness, ADMIN);
    const plain = await (await admin.get('/admin/imports')).text();
    assert.match(plain, /companies\.csv/);
    assert.doesNotMatch(plain, /Apollo company lookup/);
    assert.match(plain, /Include enrichment lookups/);
    const all = await (await admin.get('/admin/imports?enrichment=1')).text();
    assert.match(all, /Apollo company lookup/);
  } finally {
    harness.server.closeAllConnections();
    harness.server.close();
  }
});

test('managers, bankers and analysts get 403 on every import route and the pre-register form', async () => {
  const harness = await start();
  try {
    const batchId = await committed(harness);
    for (const actor of [MANAGER, BANKER, ANALYST]) {
      const who = client(harness, actor);
      assert.equal((await who.get('/admin/imports')).status, 403);
      assert.equal((await who.get(`/admin/imports/${batchId}`)).status, 403);
      assert.equal((await who.get(`/admin/imports/${batchId}/failed-rows`)).status, 403);
      assert.equal((await who.upload('companies', COMPANIES)).status, 403);
      assert.equal((await who.post(`/admin/imports/${batchId}/commit`)).status, 403);
      assert.equal((await who.post(`/admin/imports/${batchId}/undo`)).status, 403);
      assert.equal((await who.post('/admin/users/register', { email: 'x@y.test' })).status, 403);
    }
    const commands = ['import.undo', 'user.preRegister'];
    for (const command of commands) {
      assert.equal(
        statusOf(() => run(harness.db, MANAGER, command, {})),
        403,
      );
    }
  } finally {
    harness.server.closeAllConnections();
    harness.server.close();
  }
});

test('pre-registering a user lets an import name them, and their first sign-in claims the row', () => {
  const db = freshDatabase();
  const unit = (db.prepare('SELECT id FROM units LIMIT 1').get() as { id: string }).id;
  const input = {
    email: 'New.Banker@cu.example',
    displayName: 'New Banker',
    role: 'banker',
    unitId: unit,
  };
  const made = run(db, ADMIN, 'user.preRegister', input);
  assert.equal(
    statusOf(() => run(db, ADMIN, 'user.preRegister', input)),
    409,
  );
  const row = db.prepare('SELECT email, entra_oid, status FROM users WHERE id = ?').get(made.id);
  assert.deepEqual(
    { ...row },
    { email: 'new.banker@cu.example', entra_oid: null, status: 'active' },
  );
  const claimed = run(db, { id: 'system:sign-in', name: 'sign-in', role: 'admin' }, 'user.signIn', {
    entraOid: 'oid-1',
    email: 'new.banker@cu.example',
    displayName: 'New Banker',
    role: 'banker',
  });
  assert.equal(claimed.id, made.id);
});

test('download of a failed-rows file needs a real batch id', async () => {
  const harness = await start();
  try {
    const reply = await client(harness, ADMIN).get('/admin/imports/..%2F..%2Fx/failed-rows');
    assert.equal(reply.status, 404);
  } finally {
    harness.server.closeAllConnections();
    harness.server.close();
  }
});

test('an admin may commit and leave out the refused rows; the batch page lists them', async () => {
  const harness = await start();
  try {
    const admin = client(harness, ADMIN);
    const text =
      'Record ID,Company name,Annual revenue\n1,Acme Widgets LLC,\n2,Bad Row Inc,(15000)\n3,Cedar Mill Inc,250k\n';
    const batchId = await dryRun(harness, text);
    const page = await (await admin.get(`/admin/imports/${batchId}`)).text();
    assert.match(page, /Leave out the refused rows/);
    assert.match(page, /commit and leave out the 1 refused row/);
    const plain = await admin.post(`/admin/imports/${batchId}/commit`);
    assert.equal(plain.status, 303);
    assert.equal(companyCount(harness.db), 0, 'without the choice a refused row still blocks');
    const second = await dryRun(harness, text);
    const commit = await admin.post(`/admin/imports/${second}/commit`, { leaveOut: '1' });
    assert.equal(commit.status, 303);
    assert.match(commit.headers.get('location') ?? '', /notice=leftout/);
    assert.equal(companyCount(harness.db), 2);
    const done = await (await admin.get(commit.headers.get('location') ?? '')).text();
    assert.match(done, /Left out/);
    assert.match(done, /left out of this import: 3\./);
    const status = harness.db.prepare('SELECT status FROM import_batches WHERE id = ?');
    const committed = (commit.headers.get('location') ?? '').split('?')[0]?.split('/').pop();
    assert.equal((status.get(committed ?? '') as { status: string }).status, 'committed');
  } finally {
    harness.server.closeAllConnections();
    harness.server.close();
  }
});
