import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../src/auth/actor.ts';
import { createSession, findSession } from '../src/auth/sessions.ts';
import { createApp } from '../src/http/app.ts';
import { authorLabel } from '../src/http/pages/timeline-source.ts';
import { addCompany, addContact } from './deal-helpers.ts';
import { ADMIN, BANKER, freshDatabase, run } from './helpers.ts';
import { buildWorld } from './sight-world.ts';
import { crawl, unguardedSql } from './sight-harness.ts';
import { withScope } from '../src/http/form-state.ts';
import { html } from '../src/http/html.ts';
import { layoutSections } from '../src/http/pages/record-sections.ts';

function barOf(text: string): string {
  return text.slice(text.indexOf('class="record-bar"'), text.indexOf('class="section-nav"'));
}

const SECTION_COUNT = (label: string, count: number) =>
  new RegExp(`href="#sec-[a-z]+"\\s*>${label} <span class="count">${count}</span>`);

test('the deal action bar has the stage move, log, task, email and prep links for a banker', async () => {
  const world = buildWorld();
  const path = `/deals/${world.deals.north}`;
  const banker = (await crawl(world.db, world.actors.northBanker, [path]))[path]!;
  assert.equal(banker.status, 200);
  const bar = barOf(banker.text);
  assert.match(bar, new RegExp(`href="${path}\\?add=log-call#log-call"`));
  assert.match(bar, new RegExp(`href="${path}\\?add=add-task#add-task"`));
  assert.match(bar, /Next stage ›/);
  assert.match(bar, /aria-label="Move to /);
  assert.match(bar, /href="\/companies\/[^"]+\/prep"/);
  assert.match(bar, /class="stage-meter"/);
  assert.doesNotMatch(banker.text, /deal-actions/);
});

test('an analyst gets the prep link and the stage, and no write links', async () => {
  const world = buildWorld();
  const path = `/deals/${world.deals.north}`;
  const page = (await crawl(world.db, world.actors.northAnalyst, [path]))[path]!;
  const bar = barOf(page.text);
  assert.match(bar, /Prep/);
  assert.doesNotMatch(bar, /Log a call|Add task|Next stage/);
});

test('the company and contact bars carry their own actions', async () => {
  const world = buildWorld();
  run(world.db, ADMIN, 'contactMethod.add', {
    contactId: world.contactId,
    kind: 'phone',
    value: '555-0100',
  });
  const paths = [`/companies/${world.companyId}`, `/contacts/${world.contactId}`];
  const pages = await crawl(world.db, world.actors.northBanker, paths);
  const company = pages[paths[0]!]!.text;
  assert.match(company, /Company actions/);
  assert.match(company, new RegExp(`href="/deals/new\\?companyId=${world.companyId}"`));
  assert.match(company, /\?add=log-call#log-call/);
  assert.match(company, /\?add=add-task#add-task/);
  const contact = pages[paths[1]!]!.text;
  assert.match(contact, /Contact actions/);
  assert.match(contact, /href="tel:5550100"[^>]*>Call</);
  assert.match(contact, /href="mailto:shared\.person@example\.test"/);
  const analyst = (await crawl(world.db, world.actors.northAnalyst, [paths[0]!]))[paths[0]!]!;
  assert.doesNotMatch(analyst.text, /\?add=log-call|New deal/);
});

test('the deal summary leads with six fields and folds the rest into All details', async () => {
  const world = buildWorld();
  run(world.db, ADMIN, 'customField.create', {
    object: 'deal',
    label: 'Annual review',
    kind: 'text',
    required: true,
  });
  const path = `/deals/${world.deals.north}`;
  const text = (await crawl(world.db, world.actors.northBanker, [path]))[path]!.text;
  const fold = text.indexOf('class="all-details"');
  assert.ok(fold > 0);
  const top = text.slice(text.indexOf('<h2>Summary'), fold);
  for (const label of [
    'Amount',
    'Stage',
    'Expected close',
    'Next step',
    'Primary contact',
    'Owner',
  ]) {
    // A label may carry its tip: the label text then sits in the tip's own span.
    assert.match(
      top,
      new RegExp(`<dt>(?:<span class="tip"><span class="tip-label">)?${label}<`),
      label,
    );
  }
  assert.doesNotMatch(
    top,
    /<dt>(?:<span class="tip"><span class="tip-label">)?(Rate|Term|Collateral|Probability)</,
  );
  assert.match(top, /class="needed"[^]*Annual review/);
  const rest = text.slice(fold, fold + 4000);
  assert.match(rest, /<dt>Rate<\/dt>/);
  assert.match(rest, /<dt>Collateral<\/dt>/);
});

test('section counts follow the viewer: another team’s deal, loan and task are not counted', async () => {
  const world = buildWorld();
  const path = `/companies/${world.companyId}`;
  const north = (await crawl(world.db, world.actors.northBanker, [path]))[path]!.text;
  const east = (await crawl(world.db, world.actors.eastBanker, [path]))[path]!.text;
  for (const label of ['Deals', 'Loans', 'Tasks']) {
    assert.match(north, SECTION_COUNT(label, 2), `north ${label}`);
    assert.match(east, SECTION_COUNT(label, 1), `east ${label}`);
  }
  assert.doesNotMatch(north, /East deal|East task|EAST-LOAN|East-LOAN/i);
  const contactPath = `/contacts/${world.contactId}`;
  const contact = (await crawl(world.db, world.actors.northBanker, [contactPath]))[contactPath]!;
  assert.match(contact.text, SECTION_COUNT('Deals', 2));
  assert.match(contact.text, SECTION_COUNT('Loans', 2));
  const dealPath = `/deals/${world.deals.north}`;
  const deal = (await crawl(world.db, world.actors.northBanker, [dealPath]))[dealPath]!;
  assert.match(deal.text, SECTION_COUNT('Tasks', 1));
  assert.match(deal.text, SECTION_COUNT('Loans', 1));
});

test('record pages and their counts read only sight-checked rows', async () => {
  const world = buildWorld();
  const paths = [
    `/companies/${world.companyId}`,
    `/contacts/${world.contactId}`,
    `/deals/${world.deals.north}`,
  ];
  const unguarded = await unguardedSql(world.db, () =>
    crawl(world.db, world.actors.northBanker, paths),
  );
  assert.deepEqual(unguarded, []);
});

test('the company page orders Timeline, Deals, Loans, Tasks, then the rest, with the lookup folded', async () => {
  const world = buildWorld();
  const path = `/companies/${world.companyId}`;
  const text = (await crawl(world.db, world.actors.northBanker, [path]))[path]!.text;
  const at = (id: string) => text.indexOf(`id="sec-${id}"`);
  assert.ok(at('timeline') > 0);
  assert.ok(at('timeline') < at('deals') && at('deals') < at('loans') && at('loans') < at('tasks'));
  assert.ok(at('tasks') < at('people'));
});

test('folds are open only when they hold something, a closed fold never is, and a phone folds all', () => {
  const full = html`<p>content</p>`;
  const empty = html`<section class="card empty-row">
    <span class="empty-message">Nothing</span>
  </section>`;
  const slots = [
    { info: { id: 'a', label: 'A', fold: 'auto' as const }, out: full },
    { info: { id: 'b', label: 'B', fold: 'auto' as const }, out: empty },
    { info: { id: 'c', label: 'C', fold: 'closed' as const }, out: full },
  ];
  const text = layoutSections(slots, {}).body.join('');
  assert.match(text, /<details\s+class="fold"\s+id="sec-a"\s+open\s*>/);
  assert.match(text, /<details\s+class="fold fold-empty"\s+id="sec-b"\s*>/);
  assert.match(text, /<summary>B <span class="fold-note">Nothing<\/span><\/summary>/);
  assert.match(text, /<details\s+class="fold"\s+id="sec-c"\s*>/);
  const phone = withScope('/', undefined, () => layoutSections(slots, {}).body.join(''), true);
  assert.doesNotMatch(phone, /<details[^>]* open/);
});

test('a deal and a contact show Open tasks above the Timeline', async () => {
  const world = buildWorld();
  const paths = [`/deals/${world.deals.north}`, `/contacts/${world.contactId}`];
  const pages = await crawl(world.db, world.actors.northBanker, paths);
  for (const path of paths) {
    const text = pages[path]!.text;
    assert.ok(text.indexOf('id="sec-tasks"') < text.indexOf('id="sec-timeline"'), path);
  }
});

function contactAt(db: DatabaseSync, lifecycle: 'member' | 'prospect') {
  const companyId = addCompany(db, `${lifecycle} Farm Supply`);
  db.prepare('UPDATE companies SET lifecycle = ? WHERE id = ?').run(lifecycle, companyId);
  const contactId = addContact(db, 'Harlan Pruitt');
  run(db, ADMIN, 'companyContact.add', { companyId, contactId, role: 'owner' });
  return { companyId, contactId };
}

test('a contact’s header leads with the person and takes the company’s membership', async () => {
  const db = freshDatabase();
  const member = contactAt(db, 'member');
  const prospect = contactAt(db, 'prospect');
  const paths = [`/contacts/${member.contactId}`, `/contacts/${prospect.contactId}`];
  const pages = await crawl(db, ADMIN, paths);
  const memberText = pages[paths[0]!]!.text;
  assert.match(
    memberText,
    /Owner at\s*<a href="\/companies\/[^"]+">member Farm Supply<\/a>\s*\(Member\)/,
  );
  assert.doesNotMatch(memberText, /pill[^>]*>Prospect</);
  assert.match(pages[paths[1]!]!.text, /\(Prospect\)/);
  assert.match(memberText, /aria-label="Meeting prep for member Farm Supply"/);
});

test('emails and phones are plain links on the contact page; Edit and Remove sit in Edit contact', async () => {
  const world = buildWorld();
  const path = `/contacts/${world.contactId}`;
  const text = (await crawl(world.db, world.actors.northBanker, [path]))[path]!.text;
  const card = text.slice(text.indexOf('Emails and phones'), text.indexOf('<h2>Details'));
  assert.match(card, /mailto:shared\.person@example\.test/);
  assert.doesNotMatch(card, /Remove|Edit/);
  const edit = text.slice(text.indexOf('Edit contact'));
  assert.match(edit, /\/methods\/[^"]+\/remove/);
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

function poster(harness: Harness, actor: Actor) {
  const token = createSession(harness.db, actor.id);
  const csrf = findSession(harness.db, token)?.csrfToken ?? '';
  return (path: string, fields: Record<string, string>) =>
    fetch(`${harness.base}${path}`, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        cookie: `crm_session=${token}`,
        'content-type': 'application/x-www-form-urlencoded',
        'sec-fetch-site': 'same-origin',
      },
      body: new URLSearchParams({
        _csrf: csrf,
        idempotencyKey: crypto.randomUUID(),
        _form: path,
        _page: `${path}/new`.replace('/companies/new', '/companies/new'),
        ...fields,
      }),
    });
}

test('a refused create form shows the problem beside the field and keeps what was typed', async () => {
  const harness = await start();
  try {
    const post = poster(harness, BANKER);
    const response = await post('/companies', {
      _page: '/companies/new',
      legalName: '',
      dbaName: 'Keeps This DBA',
    });
    assert.equal(response.status, 400);
    const text = await response.text();
    assert.match(text, /Legal name \(required\)/);
    assert.match(text, /<span class="field-error" id="legalName-error">Legal name [^<]+<\/span>/);
    assert.match(text, /name="legalName"[^>]*aria-describedby="legalName-error"/);
    assert.match(text, /value="Keeps This DBA"/);
  } finally {
    harness.server.close();
  }
});

test('a duplicate company links to the one that exists', async () => {
  const harness = await start();
  try {
    const existing = run(harness.db, BANKER, 'company.create', { legalName: 'Dup Supply Co' });
    const post = poster(harness, BANKER);
    const response = await post('/companies', {
      _page: '/companies/new',
      legalName: 'Dup Supply Co',
    });
    assert.equal(response.status, 409);
    const text = await response.text();
    const link = `<a href="/companies/${existing.id}">Open the existing company</a>`;
    assert.ok(text.split(link).length >= 3, 'in the banner and beside the field');
    assert.match(text, /name="legalName"[^>]*aria-describedby="legalName-error"/);
  } finally {
    harness.server.close();
  }
});

test('a duplicate email on a new contact links to that contact', async () => {
  const harness = await start();
  try {
    const existing = run(harness.db, BANKER, 'contact.create', {
      firstName: 'Ada',
      lastName: 'Lovelace',
      email: 'ada@example.test',
    });
    const post = poster(harness, BANKER);
    const response = await post('/contacts', {
      _page: '/contacts/new',
      firstName: 'Ada',
      lastName: 'Two',
      email: 'ada@example.test',
    });
    assert.equal(response.status, 409);
    assert.match(await response.text(), new RegExp(`href="/contacts/${existing.id}"`));
  } finally {
    harness.server.close();
  }
});

test('new deal and new loan are two-column forms with required marks; loan terms are folded', async () => {
  const world = buildWorld();
  const pages = await crawl(world.db, world.actors.northBanker, ['/deals/new', '/loans/new']);
  const deal = pages['/deals/new']!.text;
  assert.match(deal, /<form[^>]*class="field-grid"/);
  assert.match(deal, /Company \(required\)/);
  assert.match(deal, /<details class="terms-fold"\s*>\s*<summary>Loan terms/);
  assert.match(pages['/loans/new']!.text, /<form[^>]*class="field-grid"/);
  assert.match(pages['/loans/new']!.text, /Original amount \(required\)/);
});

test('the timeline opens on Activities and puts deal history one click away', async () => {
  const world = buildWorld();
  const path = `/deals/${world.deals.north}`;
  world.db
    .prepare(
      `INSERT INTO deal_events (deal_id, kind, status, actor_id, human, at)
       VALUES (?, 'created', 'open', ?, 1, '2026-12-01T15:00:00.000Z')`,
    )
    .run(world.deals.north, world.actors.northBanker.id);
  const pages = await crawl(world.db, world.actors.northBanker, [path, `${path}?show=all`]);
  const first = pages[path]!.text;
  assert.match(first, /aria-current="true"\s*>Activities</);
  assert.doesNotMatch(first, /Deal history<\/div>|· Deal history/);
  assert.match(pages[`${path}?show=all`]!.text, /· Deal history/);
});

test('mail and calendar entries say where they came from, not system:mail', () => {
  const base = { author: null, created_by: 'system:mail' };
  assert.equal(authorLabel({ ...base, kind: 'meeting' }), 'From your Outlook calendar');
  assert.equal(authorLabel({ ...base, kind: 'email' }), 'From your Outlook mail');
  assert.equal(authorLabel({ ...base, author: 'Priya', kind: 'call' }), 'Priya');
});
