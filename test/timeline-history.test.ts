import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { Actor } from '../src/auth/actor.ts';
import { createSession } from '../src/auth/sessions.ts';
import { createApp } from '../src/http/app.ts';
import { timelineCard } from '../src/http/pages/timeline.ts';
import { dealContactsPanel } from '../src/http/pages/deal-contacts.ts';
import type { ShowMode } from '../src/http/pages/timeline-history.ts';
import { addCompany, addContact, pipelineId, stageId } from './deal-helpers.ts';
import { ANALYST, BANKER, MANAGER, freshDatabase, run } from './helpers.ts';

function setup(db: DatabaseSync) {
  const company = addCompany(db);
  const contact = addContact(db, 'Pat Baker');
  const deal = run(db, BANKER, 'deal.create', {
    companyId: company,
    pipelineId: pipelineId(db),
    product: 'term_loan',
    name: 'Bakery expansion',
    requestedAmountCents: 100_000,
  });
  run(db, BANKER, 'dealContact.add', { dealId: deal.id, contactId: contact, role: 'guarantor' });
  const discovery = stageId(db, pipelineId(db), 'discovery');
  run(db, BANKER, 'deal.move', { id: deal.id, stageId: discovery }, 1);
  return { company, contact, deal: deal.id };
}

function render(db: DatabaseSync, target: Record<string, string>, show: ShowMode = 'all') {
  return timelineCard(db, target, { actor: ANALYST, show }).toString();
}

test('a contact timeline holds deal activity with a via link, deal history and filters', () => {
  const db = freshDatabase();
  const { contact, deal } = setup(db);
  run(db, BANKER, 'activity.log', { kind: 'note', subject: 'Deal-only note', dealId: deal });
  run(db, BANKER, 'activity.log', { kind: 'note', subject: 'Direct note', contactId: contact });
  const all = render(db, { contactId: contact });
  assert.match(all, /Deal-only note/);
  assert.match(all, /via <a href="\/deals\/[^"]+">Bakery expansion<\/a>/);
  assert.equal(all.match(/Deal-only note/g)?.length, 1);
  assert.match(all, /Bakery expansion<\/a>: Moved from Lead to Discovery/);
  const activities = render(db, { contactId: contact }, 'activities');
  assert.match(activities, /Deal-only note/);
  assert.doesNotMatch(activities, /Moved from Lead/);
  const history = render(db, { contactId: contact }, 'history');
  assert.match(history, /Moved from Lead to Discovery/);
  assert.doesNotMatch(history, /Deal-only note|Direct note/);
});

test('a deal timeline interleaves history and contact activity since the deal began', () => {
  const db = freshDatabase();
  const { contact, deal } = setup(db);
  run(db, BANKER, 'activity.log', { kind: 'call', subject: 'Called Pat', contactId: contact });
  run(db, BANKER, 'activity.log', {
    kind: 'note',
    subject: 'Ancient note',
    contactId: contact,
    occurredAt: '2020-01-01',
  });
  const page = render(db, { dealId: deal });
  assert.match(page, /Called Pat/);
  assert.match(page, /via <a href="\/contacts\/[^"]+">Pat Baker<\/a>/);
  assert.match(page, /Created in Lead/);
  assert.match(page, /Moved from Lead to Discovery/);
  assert.doesNotMatch(page, /Ancient note/);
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

async function page(harness: Harness, actor: Actor, path: string): Promise<string> {
  const token = createSession(harness.db, actor.id);
  const response = await fetch(`${harness.base}${path}`, {
    headers: { cookie: `crm_session=${token}` },
  });
  assert.equal(response.status, 200);
  return response.text();
}

function auditRow(db: DatabaseSync, type: string, id: string, after: object, before?: object) {
  db.prepare(
    `INSERT INTO audit_log
       (at, actor_id, actor_role, command, record_type, record_id, before_json, after_json)
     VALUES ('2026-12-01T10:00:00.000Z', 'system:mail', 'admin', 'x', ?, ?, ?, ?)`,
  ).run(type, id, before ? JSON.stringify(before) : null, JSON.stringify(after));
}

test('the changes card shows names, hides ids, versions and mail text', async () => {
  const harness = await start();
  try {
    const { db } = harness;
    const { deal } = setup(db);
    run(db, MANAGER, 'deal.setOwner', { id: deal, ownerId: MANAGER.id }, 2);
    const secret = { subject: 'SECRET SUBJECT', snippet: 'SECRET SNIPPET', body: 'SECRET BODY' };
    auditRow(
      db,
      'deal',
      deal,
      { ...secret, version: 9, name: 'Renamed' },
      { ...secret, name: 'Old' },
    );
    auditRow(db, 'mail_message', deal, { subject: 'MAIL SUBJECT' });
    const body = await page(harness, ANALYST, `/deals/${deal}`);
    assert.match(body, /Changes/);
    assert.match(body, /Owner: Test Banker → Test Manager/);
    assert.match(body, /Name: Old → Renamed/);
    assert.match(body, /Outlook/);
    assert.doesNotMatch(body, /Version:|SECRET|MAIL SUBJECT/);
    for (let index = 0; index < 30; index += 1) {
      auditRow(db, 'deal', deal, { name: `N${index}` }, { name: 'before' });
    }
    assert.match(await page(harness, BANKER, `/deals/${deal}`), />Show all</);
    const everything = await page(harness, BANKER, `/deals/${deal}?changes=all`);
    assert.doesNotMatch(everything, />Show all</);
    assert.match(everything, /Owner: Test Banker → Test Manager/);
  } finally {
    harness.server.close();
  }
});

test('the board pluralises counts and shows a new deal as new in stage', async () => {
  const harness = await start();
  try {
    setup(harness.db);
    const body = await page(harness, ANALYST, '/boards/commercial');
    assert.match(body, /1 deal ·/);
    assert.doesNotMatch(body, /1 deals/);
    assert.match(body, /0 deals ·/);
    assert.match(body, /board-scroll/);
    assert.match(body, /New in stage/);
    assert.doesNotMatch(body, /0 days in stage/);
  } finally {
    harness.server.close();
  }
});

test('a primary contact who is not among the deal people still sees the deal on their timeline', () => {
  const db = freshDatabase();
  const company = addCompany(db);
  const contact = addContact(db, 'Alex Primary');
  const deal = run(db, BANKER, 'deal.create', {
    companyId: company,
    pipelineId: pipelineId(db),
    product: 'term_loan',
    name: 'Primary-only deal',
    requestedAmountCents: 100_000,
    primaryContactId: contact,
  });
  db.prepare('DELETE FROM deal_contacts WHERE deal_id = ?').run(deal.id);
  run(db, BANKER, 'activity.log', { kind: 'note', subject: 'Deal note', dealId: deal.id });
  run(db, BANKER, 'activity.log', { kind: 'note', subject: 'Contact note', contactId: contact });
  const contactView = render(db, { contactId: contact });
  assert.match(contactView, /Deal note/);
  assert.match(contactView, /via <a href="\/deals\/[^"]+">Primary-only deal<\/a>/);
  assert.match(contactView, /Primary-only deal<\/a>: Created/);
  assert.match(render(db, { dealId: deal.id }), /Contact note/);
});

test('the people panel lists a primary contact who holds no role, and system history names the source', () => {
  const db = freshDatabase();
  const company = addCompany(db);
  const contact = addContact(db, 'Alex Primary');
  const deal = run(db, BANKER, 'deal.create', {
    companyId: company,
    pipelineId: pipelineId(db),
    product: 'term_loan',
    name: 'Primary-only deal',
    requestedAmountCents: 100_000,
    primaryContactId: contact,
  });
  db.prepare('DELETE FROM deal_contacts WHERE deal_id = ?').run(deal.id);
  db.prepare(
    `INSERT INTO deal_events (deal_id, kind, status, amount_cents, actor_id, human, at)
     VALUES (?, 'amount', 'open', 200000, 'import:someone', 0, '2099-01-01T00:00:00.000Z')`,
  ).run(deal.id);
  const people = dealContactsPanel(db, ANALYST, deal.id).toString();
  assert.match(people, /Alex Primary/);
  assert.doesNotMatch(people, /Nobody is on this deal yet/);
  const history = render(db, { dealId: deal.id }, 'history');
  assert.match(history, /· Import · Deal history/);
  assert.doesNotMatch(history, /import:someone/);
});
