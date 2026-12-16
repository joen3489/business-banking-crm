import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import { createSession, findSession } from '../src/auth/sessions.ts';
import { choiceRows } from '../src/domain/choices.ts';
import { CHOICE_LISTS, DEAL_ROLES, labelOf } from '../src/domain/vocab.ts';
import { createApp } from '../src/http/app.ts';
import { addCompany, pipelineId } from './deal-helpers.ts';
import { ADMIN, ANALYST, BANKER, MANAGER, freshDatabase, run, statusOf } from './helpers.ts';
import type { Actor } from '../src/auth/actor.ts';

function choice(db: DatabaseSync, list: string, value: string) {
  return db
    .prepare('SELECT * FROM choice_values WHERE list = ? AND value = ?')
    .get(list, value) as { id: string; version: number; label: string; position: number };
}

function newDeal(db: DatabaseSync, product = 'term_loan') {
  return run(db, BANKER, 'deal.create', {
    companyId: addCompany(db),
    pipelineId: pipelineId(db),
    product,
  });
}

test('the seeded lists equal the vocabulary constants, in order', () => {
  const db = freshDatabase();
  for (const list of CHOICE_LISTS) {
    const rows = db
      .prepare('SELECT value, label FROM choice_values WHERE list = ? ORDER BY position')
      .all(list.name) as { value: string; label: string }[];
    assert.deepEqual(
      rows.map((row) => [row.value, row.label]),
      list.vocabulary,
      list.name,
    );
  }
  assert.ok(DEAL_ROLES.some(([value]) => value === 'borrower'));
  assert.ok(DEAL_ROLES.some(([value]) => value === 'broker'));
});

test('choice.add derives a value, appends it, and refuses a repeat', () => {
  const db = freshDatabase();
  const added = run(db, ADMIN, 'choice.add', { list: 'deal_role', label: 'Loan Officer' });
  assert.equal(added.version, 1);
  const row = choice(db, 'deal_role', 'loan_officer');
  assert.equal(row.label, 'Loan Officer');
  assert.equal(row.position, DEAL_ROLES.length);
  assert.equal(
    statusOf(() => run(db, ADMIN, 'choice.add', { list: 'deal_role', label: 'loan officer' })),
    409,
  );
  assert.equal(
    statusOf(() => run(db, ADMIN, 'choice.add', { list: 'deal_role', label: '!!!' })),
    400,
  );
  assert.equal(labelOf(DEAL_ROLES, 'loan_officer'), 'Loan Officer');
});

test('choice.relabel and choice.move are versioned and audited', () => {
  const db = freshDatabase();
  const first = choice(db, 'deal_role', 'decision_maker');
  const second = choice(db, 'deal_role', 'borrower_signer');
  const renamed = run(db, ADMIN, 'choice.relabel', { id: first.id, label: 'Term loans' }, 1);
  assert.equal(renamed.version, 2);
  assert.equal(
    statusOf(() => run(db, ADMIN, 'choice.relabel', { id: first.id, label: 'x' }, 1)),
    409,
  );
  assert.equal(
    statusOf(() => run(db, ADMIN, 'choice.move', { id: first.id, direction: 'up' }, 2)),
    409,
  );
  run(db, ADMIN, 'choice.move', { id: first.id, direction: 'down' }, 2);
  assert.equal(choice(db, 'deal_role', 'decision_maker').position, second.position);
  assert.equal(choice(db, 'deal_role', 'borrower_signer').position, first.position);
  const audits = db
    .prepare("SELECT count(*) AS n FROM audit_log WHERE command LIKE 'choice.%'")
    .get() as { n: number };
  assert.equal(audits.n, 2);
});

test('only admins run the choice commands', () => {
  const db = freshDatabase();
  const row = choice(db, 'deal_role', 'guarantor');
  for (const actor of [MANAGER, BANKER, ANALYST]) {
    const attempts: [string, Record<string, unknown>, number?][] = [
      ['choice.add', { list: 'deal_role', label: 'Leasing' }],
      ['choice.relabel', { id: row.id, label: 'Gear' }, 1],
      ['choice.move', { id: row.id, direction: 'up' }, 1],
      ['choice.archive', { id: row.id }, 1],
      ['choice.restore', { id: row.id }, 1],
    ];
    for (const [command, input, version] of attempts) {
      assert.equal(
        statusOf(() => run(db, actor, command, input, version)),
        403,
        `${actor.role} ${command}`,
      );
    }
  }
});

test('archiving hides a value from new records, but old records keep it and stay editable', () => {
  const db = freshDatabase();
  const deal = newDeal(db, 'equipment');
  const row = db.prepare("SELECT id FROM products WHERE key = 'equipment'").get() as { id: string };
  const archived = run(db, ADMIN, 'product.archive', { id: row.id }, 1);
  assert.equal(
    statusOf(() => newDeal(db, 'equipment')),
    400,
  );
  const unchanged = { id: deal.id, name: 'Renamed', product: 'equipment' };
  assert.equal(run(db, BANKER, 'deal.update', unchanged, 1).version, 2);
  assert.equal(
    statusOf(() => run(db, BANKER, 'deal.update', { ...unchanged, product: 'term_loan' }, 2)),
    0,
  );
  assert.equal(
    statusOf(() => run(db, BANKER, 'deal.update', { ...unchanged, product: 'equipment' }, 3)),
    400,
  );
  assert.equal(labelOf(DEAL_ROLES, 'decision_maker'), 'Decision maker');
  run(db, ADMIN, 'product.restore', { id: row.id }, archived.version);
  assert.equal(
    statusOf(() => newDeal(db, 'equipment')),
    0,
  );
});

test('locked values can be relabelled but not archived', () => {
  const db = freshDatabase();
  const row = choice(db, 'lost_reason', 'withdrew');
  assert.equal(
    statusOf(() => run(db, ADMIN, 'choice.archive', { id: row.id }, 1)),
    409,
  );
  run(db, ADMIN, 'choice.relabel', { id: row.id, label: 'Member withdrew' }, 1);
  assert.equal(
    choiceRows(db, 'lost_reason').find((item) => item.value === 'withdrew')?.label,
    'Member withdrew',
  );
});

test('pipeline.create adds built-in stages; pipeline.archive is refused with open deals', () => {
  const db = freshDatabase();
  assert.equal(
    statusOf(() => run(db, BANKER, 'pipeline.create', { name: 'Leasing' })),
    403,
  );
  const created = run(db, MANAGER, 'pipeline.create', { name: 'Leasing' });
  assert.equal(
    statusOf(() => run(db, MANAGER, 'pipeline.create', { name: 'leasing' })),
    409,
  );
  const stages = db
    .prepare('SELECT kind FROM pipeline_stages WHERE pipeline_id = ? ORDER BY position')
    .all(created.id) as { kind: string }[];
  assert.deepEqual(
    stages.map((stage) => stage.kind),
    ['open', 'won', 'lost'],
  );
  const renamed = run(db, MANAGER, 'pipeline.rename', { id: created.id, name: 'Equipment' }, 1);
  const leasing = { label: 'Leasing', family: 'other', amountMeaning: 'loan_amount' };
  run(db, ADMIN, 'product.create', { ...leasing, pipelineId: created.id, isLending: true });
  const deal = run(db, BANKER, 'deal.create', {
    companyId: addCompany(db),
    pipelineId: created.id,
    product: 'leasing',
  });
  assert.equal(
    statusOf(() => run(db, MANAGER, 'pipeline.archive', { id: created.id }, renamed.version)),
    409,
  );
  assert.equal(
    statusOf(() => run(db, MANAGER, 'pipeline.archive', { id: pipelineId(db) }, 1)),
    409,
  );
  db.prepare(
    "UPDATE deals SET status = 'lost', lost_reason = 'other', closed_on = '2026-12-10' WHERE id = ?",
  ).run(deal.id);
  run(db, MANAGER, 'pipeline.archive', { id: created.id }, renamed.version);
  assert.equal(
    (
      db.prepare('SELECT archived FROM pipelines WHERE id = ?').get(created.id) as {
        archived: number;
      }
    ).archived,
    1,
  );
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

test('the Choice lists page is admin-only; a new deal role shows in the deal People form at once', async () => {
  const harness = await start();
  try {
    const admin = client(harness, ADMIN);
    assert.equal((await client(harness, MANAGER).get('/admin/choices')).status, 403);
    const listing = await (await admin.get('/admin/choices')).text();
    assert.match(listing, /Deal roles/);
    assert.match(listing, /Used by the system/);
    const added = await admin.post('/admin/choices', { list: 'deal_role', label: 'Underwriter' });
    assert.equal(added.status, 303);
    const deal = newDeal(harness.db);
    const banker = client(harness, BANKER);
    const before = await (await banker.get(`/deals/${deal.id}`)).text();
    assert.match(before, /value="underwriter"[^>]*>\s*Underwriter/);
    const row = choice(harness.db, 'deal_role', 'underwriter');
    await admin.post(`/admin/choices/${row.id}/archive`, { expectedVersion: '1' });
    const after = await (await banker.get(`/deals/${deal.id}`)).text();
    assert.doesNotMatch(after, /value="underwriter"/);
    assert.match(await (await admin.get('/admin/choices')).text(), /Archived/);
  } finally {
    harness.server.close();
  }
});
