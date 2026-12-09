import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { createSession } from '../src/auth/sessions.ts';
import { createApp } from '../src/http/app.ts';
import { timelineCard } from '../src/http/pages/timeline.ts';
import { ANALYST, BANKER, MANAGER, OTHER_BANKER, freshDatabase, run, statusOf } from './helpers.ts';
import type { Actor } from '../src/auth/actor.ts';

const NOW = '2026-12-09T00:00:00.000Z';

function insert(db: DatabaseSync, table: string, values: Record<string, string | number>): string {
  const id = randomUUID();
  const all = { id, created_by: 'test', created_at: NOW, updated_at: NOW, ...values };
  const columns = Object.keys(all);
  db.prepare(
    `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
  ).run(...Object.values(all));
  return id;
}

function addCompany(db: DatabaseSync, name = 'Acme Bakery'): string {
  return insert(db, 'companies', { legal_name: name, name_normalized: name.toLowerCase() });
}

function addContact(db: DatabaseSync, name = 'Pat Baker'): string {
  return insert(db, 'contacts', { display_name: name, name_normalized: name.toLowerCase() });
}

function employ(db: DatabaseSync, companyId: string, contactId: string): void {
  db.prepare(
    `INSERT INTO company_contacts (id, company_id, contact_id, role, created_at, updated_at)
     VALUES (?, ?, ?, 'owner', ?, ?)`,
  ).run(randomUUID(), companyId, contactId, NOW, NOW);
}

function addDeal(db: DatabaseSync, companyId: string, name = 'Equipment loan'): string {
  const stage = db
    .prepare('SELECT pipeline_id, id FROM pipeline_stages ORDER BY position LIMIT 1')
    .get() as { pipeline_id: string; id: string };
  return insert(db, 'deals', {
    name,
    company_id: companyId,
    pipeline_id: stage.pipeline_id,
    stage_id: stage.id,
    product: 'term_loan',
    probability_bps: 1000,
    stage_entered_at: NOW,
    origin: 'manual',
  });
}

function addLoan(db: DatabaseSync, companyId: string): string {
  return insert(db, 'loans', {
    borrower_company_id: companyId,
    product: 'term_loan',
    original_amount_cents: 100000,
    status: 'booked',
  });
}

function linksOf(db: DatabaseSync, id: string): { source: string; kind: string }[] {
  const rows = db
    .prepare('SELECT * FROM activity_links WHERE activity_id = ? ORDER BY rowid')
    .all(id) as Record<string, string | null>[];
  return rows.map((row) => ({
    source: row.link_source!,
    kind: ['company_id', 'contact_id', 'deal_id', 'loan_id'].find((column) => row[column])!,
  }));
}

function log(db: DatabaseSync, actor: Actor, input: Record<string, unknown>) {
  return run(db, actor, 'activity.log', { kind: 'note', subject: 'Hello', ...input });
}

function render(
  db: DatabaseSync,
  actor: Actor,
  target: Record<string, string>,
  extra: { before?: string; hidden?: boolean } = {},
) {
  return timelineCard(db, target, { actor, ...extra }).toString();
}

test('logging a call on a deal links its company; a contact at one company links it too', () => {
  const db = freshDatabase();
  const company = addCompany(db);
  const deal = addDeal(db, company);
  const call = log(db, BANKER, {
    kind: 'call',
    direction: 'outbound',
    callOutcome: 'connected',
    durationMinutes: 12,
    dealId: deal,
  });
  assert.deepEqual(linksOf(db, call.id), [
    { source: 'manual', kind: 'deal_id' },
    { source: 'system', kind: 'company_id' },
  ]);
  const contact = addContact(db);
  employ(db, company, contact);
  const other = addCompany(db, 'Second Co');
  const second = addContact(db, 'Two Jobs');
  employ(db, company, second);
  employ(db, other, second);
  assert.equal(linksOf(db, log(db, BANKER, { contactId: contact }).id).length, 2);
  assert.equal(linksOf(db, log(db, BANKER, { contactId: second }).id).length, 1);
  const explicit = log(db, BANKER, { dealId: deal, companyId: company });
  assert.deepEqual(
    linksOf(db, explicit.id).map((link) => link.source),
    ['manual', 'manual'],
  );
});

test('an activity needs a link, a subject or notes, and real records', () => {
  const db = freshDatabase();
  const company = addCompany(db);
  assert.equal(
    statusOf(() => log(db, BANKER, {})),
    400,
  );
  assert.equal(
    statusOf(() => log(db, BANKER, { companyId: company, subject: '' })),
    400,
  );
  assert.equal(
    statusOf(() => log(db, BANKER, { companyId: randomUUID() })),
    404,
  );
  assert.equal(
    statusOf(() => log(db, BANKER, { companyId: company, direction: 'inbound' })),
    400,
  );
  assert.equal(
    statusOf(() => log(db, BANKER, { companyId: company, body: 'x'.repeat(20001) })),
    400,
  );
  const long = log(db, BANKER, { companyId: company, body: 'x'.repeat(20000), subject: null });
  assert.equal(long.version, 1);
});

test('analysts cannot log, update, link, hide or unhide', () => {
  const db = freshDatabase();
  const company = addCompany(db);
  const loan = addLoan(db, company);
  assert.equal(
    statusOf(() => log(db, ANALYST, { companyId: company })),
    403,
  );
  const made = log(db, BANKER, { companyId: company });
  const commands: [string, Record<string, unknown>][] = [
    ['activity.update', { id: made.id, subject: 'x' }],
    ['activity.link', { id: made.id, loanId: loan }],
    ['activity.unlink', { id: made.id, linkId: 'x' }],
    ['activity.hide', { id: made.id, reason: 'x' }],
    ['activity.unhide', { id: made.id }],
  ];
  for (const [command, input] of commands) {
    const versioned = command === 'activity.update' || command.endsWith('hide');
    assert.equal(
      statusOf(() => run(db, ANALYST, command, input, versioned ? 1 : undefined)),
      403,
      command,
    );
  }
});

test('only the author or a manager updates, and only manual activities', () => {
  const db = freshDatabase();
  const company = addCompany(db);
  const made = log(db, BANKER, { companyId: company });
  const edit = { id: made.id, subject: 'Changed' };
  assert.equal(
    statusOf(() => run(db, OTHER_BANKER, 'activity.update', edit, 1)),
    403,
  );
  assert.equal(run(db, BANKER, 'activity.update', edit, 1).version, 2);
  assert.equal(
    statusOf(() => run(db, BANKER, 'activity.update', edit, 1)),
    409,
  );
  const byManager = run(db, MANAGER, 'activity.update', { id: made.id, subject: 'Boss' }, 2);
  assert.equal(byManager.version, 3);
  db.prepare("UPDATE activities SET origin = 'outlook' WHERE id = ?").run(made.id);
  assert.equal(
    statusOf(() => run(db, MANAGER, 'activity.update', edit, 3)),
    409,
  );
});

test('link adds and unlink removes, but never the last link', () => {
  const db = freshDatabase();
  const company = addCompany(db);
  const loan = addLoan(db, company);
  const made = log(db, BANKER, { companyId: company });
  run(db, BANKER, 'activity.link', { id: made.id, loanId: loan });
  assert.equal(linksOf(db, made.id).length, 2);
  assert.equal(
    statusOf(() => run(db, BANKER, 'activity.link', { id: made.id, loanId: loan })),
    409,
  );
  assert.equal(
    statusOf(() => run(db, BANKER, 'activity.link', { id: made.id })),
    400,
  );
  const sql = 'SELECT id FROM activity_links WHERE activity_id = ? ORDER BY rowid';
  const [first] = db.prepare(sql).all(made.id) as { id: string }[];
  run(db, BANKER, 'activity.unlink', { id: made.id, linkId: first!.id });
  const last = db.prepare(sql).get(made.id) as { id: string };
  assert.equal(
    statusOf(() => run(db, BANKER, 'activity.unlink', { id: made.id, linkId: last.id })),
    409,
  );
});

test('hide keeps the row, is audited and excluded; only managers unhide and see hidden', () => {
  const db = freshDatabase();
  const company = addCompany(db);
  const made = log(db, BANKER, { companyId: company, subject: 'Private chat' });
  assert.equal(
    statusOf(() => run(db, BANKER, 'activity.hide', { id: made.id, reason: '' }, 1)),
    400,
  );
  run(db, BANKER, 'activity.hide', { id: made.id, reason: 'Personal' }, 1);
  const row = db.prepare('SELECT * FROM activities WHERE id = ?').get(made.id) as Record<
    string,
    string
  >;
  assert.equal(row.hidden_by, BANKER.id);
  assert.equal(row.hidden_reason, 'Personal');
  const audit = db
    .prepare("SELECT count(*) AS n FROM audit_log WHERE command = 'activity.hide'")
    .get();
  assert.equal(audit?.n, 1);
  assert.doesNotMatch(render(db, MANAGER, { companyId: company }), /Private chat/);
  assert.match(render(db, MANAGER, { companyId: company }, { hidden: true }), /Private chat/);
  assert.doesNotMatch(render(db, BANKER, { companyId: company }, { hidden: true }), /Private chat/);
  assert.equal(
    statusOf(() => run(db, BANKER, 'activity.unhide', { id: made.id }, 2)),
    403,
  );
  run(db, MANAGER, 'activity.unhide', { id: made.id }, 2);
  assert.match(render(db, BANKER, { companyId: company }), /Private chat/);
  const unhidden = db.prepare('SELECT hidden_at FROM activities WHERE id = ?').get(made.id);
  assert.equal(unhidden?.hidden_at, null);
});

test('a company timeline includes its deals and current contacts once', () => {
  const db = freshDatabase();
  const company = addCompany(db);
  const deal = addDeal(db, company);
  const contact = addContact(db);
  const former = addContact(db, 'Former Employee');
  employ(db, company, contact);
  employ(db, company, former);
  db.prepare('UPDATE company_contacts SET ended_on = ? WHERE contact_id = ?').run(
    '2026-01-01',
    former,
  );
  log(db, BANKER, { dealId: deal, contactId: contact, subject: 'Deal and contact' });
  log(db, BANKER, { contactId: contact, subject: 'Contact only' });
  log(db, BANKER, { contactId: former, subject: 'Former only' });
  const timeline = render(db, BANKER, { companyId: company });
  assert.equal(timeline.match(/Deal and contact/g)?.length, 1);
  assert.match(timeline, /Contact only/);
  assert.doesNotMatch(timeline, /Former only/);
  assert.match(render(db, BANKER, { dealId: deal }), /Deal and contact/);
  assert.doesNotMatch(render(db, BANKER, { dealId: deal }), /Contact only/);
});

test('the timeline pages 50 at a time with a before cursor', () => {
  const db = freshDatabase();
  const company = addCompany(db);
  for (let index = 0; index < 55; index += 1) {
    const minute = String(index).padStart(2, '0');
    const occurredAt = `2026-03-01T10:${minute}`;
    log(db, BANKER, { companyId: company, subject: `Entry ${minute}`, occurredAt });
  }
  const first = render(db, BANKER, { companyId: company });
  assert.equal(first.match(/class="timeline-item"/g)?.length, 50);
  assert.match(first, /Entry 54/);
  assert.doesNotMatch(first, /Entry 04/);
  const cursor = decodeURIComponent(/before=([^&#"]+)/.exec(first)![1]!);
  const second = render(db, BANKER, { companyId: company }, { before: cursor });
  assert.equal(second.match(/class="timeline-item"/g)?.length, 5);
  assert.match(second, /Entry 04/);
  assert.match(second, /Entry 00/);
  assert.doesNotMatch(second, /Older/);
});

test('timeline text is escaped, long notes get a more expander, analysts see no log forms', () => {
  const db = freshDatabase();
  const company = addCompany(db);
  log(db, BANKER, {
    companyId: company,
    subject: '<b>bold</b>',
    body: `<script>alert(1)</script>${'y'.repeat(300)}`,
  });
  const banker = render(db, BANKER, { companyId: company });
  assert.doesNotMatch(banker, /<script>|<b>bold/);
  assert.match(banker, /&lt;script&gt;/);
  assert.match(banker, /<details class="timeline-more">/);
  assert.match(banker, /Log a call/);
  assert.doesNotMatch(render(db, ANALYST, { companyId: company }), /Log a call/);
});

async function fetchStatus(actor: Actor, path: string, db: DatabaseSync): Promise<number> {
  const token = createSession(db, actor.id);
  const server: Server = createApp(db, 'entra', {
    entra: { tenantId: 'a', clientId: 'b', clientSecret: 'c', publicOrigin: 'http://x.test' },
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const port = (server.address() as AddressInfo).port;
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      headers: { cookie: `crm_session=${token}` },
    });
    return response.status;
  } finally {
    server.close();
  }
}

test('the activity page shows to staff; a hidden one only to managers', async () => {
  const db = freshDatabase();
  const company = addCompany(db);
  const made = log(db, BANKER, { companyId: company, kind: 'call', direction: 'inbound' });
  const path = `/activities/${made.id}`;
  assert.equal(await fetchStatus(ANALYST, path, db), 200);
  assert.equal(await fetchStatus(BANKER, path, db), 200);
  assert.equal(await fetchStatus(BANKER, '/activities/missing', db), 404);
  run(db, BANKER, 'activity.hide', { id: made.id, reason: 'Oops' }, 1);
  assert.equal(await fetchStatus(BANKER, path, db), 404);
  assert.equal(await fetchStatus(MANAGER, path, db), 200);
});
