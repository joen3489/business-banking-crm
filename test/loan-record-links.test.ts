import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { configuredToday } from '../src/dates.ts';
import { addDays } from '../src/domain/key-dates.ts';
import { run } from './helpers.ts';
import { addContact, addMembership } from './loan-fixtures.ts';
import { buildTeams, crawl } from './sight-harness.ts';

const NOW = '2026-12-09T00:00:00.000Z';
const TODAY = configuredToday();

function addRole(db: DatabaseSync, companyId: string, contactId: string, role: string) {
  db.prepare(
    `INSERT INTO company_contacts (id, company_id, contact_id, role, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(randomUUID(), companyId, contactId, role, NOW, NOW);
}

function addMethod(db: DatabaseSync, contactId: string, kind: string, value: string) {
  db.prepare(
    `INSERT INTO contact_methods (id, contact_id, kind, value, value_normalized, is_primary, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
  ).run(randomUUID(), contactId, kind, value, value.toLowerCase(), NOW, NOW);
}

function setUp() {
  const fixture = buildTeams();
  const { db, actors, companyId, deals } = fixture;
  const loan = (actor: typeof actors.northBanker, number: string, dealId: string) =>
    run(db, actor, 'loan.create', {
      borrowerCompanyId: companyId,
      dealId,
      product: 'term_loan',
      originalAmountCents: 12_345_600,
      loanNumber: number,
      status: 'booked',
      maturityOn: addDays(TODAY, 12),
      nextReviewOn: addDays(TODAY, 40),
    });
  const north = loan(actors.northBanker, 'NORTH-1', deals.north);
  const east = loan(actors.eastBanker, 'EASTLOAN-9', deals.east);
  const owner = addContact(db, 'Olive Owner');
  addRole(db, companyId, owner, 'owner');
  addMethod(db, owner, 'email', 'olive@example.test');
  addMethod(db, owner, 'phone', '(555) 010-2000');
  const gone = addContact(db, 'Archie Archived');
  addRole(db, companyId, gone, 'cfo');
  db.prepare('UPDATE contacts SET archived_at = ? WHERE id = ?').run(NOW, gone);
  const secret = addContact(db, 'Eve Eastonly');
  db.prepare(
    `INSERT INTO deal_contacts (deal_id, contact_id, role, created_by, created_at)
     VALUES (?, ?, 'borrower', 'test', ?)`,
  ).run(deals.east, secret, NOW);
  addMembership(db, companyId, '2020-12-25', '555123');
  return { ...fixture, north: north.id, east: east.id, owner };
}

test('a walled loan answers 404 to a Commercial banker; its own loan page opens', async () => {
  const { db, actors, east, north } = setUp();
  const pages = await crawl(db, actors.northBanker, [`/loans/${east}`, `/loans/${north}`]);
  assert.equal(pages[`/loans/${east}`]?.status, 404);
  assert.doesNotMatch(pages[`/loans/${east}`]?.text ?? '', /EASTLOAN-9/);
  assert.equal(pages[`/loans/${north}`]?.status, 200);
});

test('the loan page never links or names a hidden deal or a hidden contact', async () => {
  const { db, actors, north, deals } = setUp();
  // The originating deal moves to the walled team after booking; the loan stays visible.
  db.prepare(
    'UPDATE deals SET unit_id = (SELECT unit_id FROM users WHERE id = ?) WHERE id = ?',
  ).run(actors.eastBanker.id, deals.north);
  // The guarantor picker lists the whole shared directory; the loan itself must name nobody hidden.
  const page = (await crawl(db, actors.northBanker, [`/loans/${north}`]))[`/loans/${north}`]!.text;
  const text = page.replace(/<datalist[\s\S]*?<\/datalist>/g, '');
  assert.doesNotMatch(text, /North deal|East deal/);
  assert.doesNotMatch(text, new RegExp(`/deals/${deals.north}|/deals/${deals.east}`));
  assert.doesNotMatch(text, /Archie Archived/);
  assert.doesNotMatch(text, /Eve Eastonly/);
});

test('people, member link, action bar, section links, crumb and changes', async () => {
  const { db, actors, north, owner, companyId } = setUp();
  run(
    db,
    actors.northBanker,
    'loan.updateBalance',
    {
      id: north,
      currentBalanceCents: 10_000_000,
      balanceAsOf: TODAY,
    },
    1,
  );
  const text = (await crawl(db, actors.northBanker, [`/loans/${north}`]))[`/loans/${north}`]!.text;
  assert.match(text, new RegExp(`<a href="/contacts/${owner}">Olive Owner</a>`));
  assert.match(text, /href="tel:5550102000"/);
  assert.match(text, /href="mailto:olive@example.test">Email borrower/);
  assert.match(text, />555123</);
  assert.match(text, new RegExp(`href="/companies/${companyId}/prep"`));
  assert.match(text, /\?add=log-call#log-call">Log a call/);
  assert.match(text, /\?add=add-task#add-task">Add task/);
  assert.match(text, /href="#sec-guarantors"/);
  assert.match(text, /href="#sec-changes"/);
  assert.match(text, /Current balance: none → \$100,000\.00/);
  assert.match(
    text,
    new RegExp(
      `<nav class="breadcrumb"[^>]*>\\s*<a href="/companies">Companies</a> / <a href="/companies/${companyId}">Shared Co</a> / <span aria-current="page">Loan NORTH-1`,
    ),
  );
  assert.match(text, /In 12 days/);
  assert.match(text, /In 40 days/);
  const balance = text.indexOf('id="balance"');
  assert.ok(balance > 0 && text.slice(balance - 40, balance).includes('<details'));
  const edit = text.indexOf('id="edit"');
  assert.ok(edit > 0 && text.indexOf('id="close"') > edit, 'Close this loan sits under Edit');
});

test('Create task and Start renewal deal carry the prefill and return to the loan', async () => {
  const { db, actors, north, companyId } = setUp();
  const text = (await crawl(db, actors.northBanker, [`/loans/${north}`]))[`/loans/${north}`]!.text;
  const renewal = /href="(\/deals\/new\?[^"]+)">Start renewal deal/.exec(text)?.[1] ?? '';
  const query = new URLSearchParams(renewal.replaceAll('&amp;', '&').split('?')[1]);
  assert.equal(query.get('companyId'), companyId);
  assert.equal(query.get('name'), 'Renewal: Loan NORTH-1');
  assert.equal(query.get('product'), 'term_loan');
  assert.equal(query.get('expectedCloseOn'), addDays(TODAY, 12));
  for (const [kind, title, due] of [
    ['maturity', 'Loan NORTH-1 matures', addDays(TODAY, 12)],
    ['review', 'Loan NORTH-1 annual review', addDays(TODAY, 40)],
  ] as const) {
    const start = text.indexOf(`id="task-${kind}"`);
    const form = text.slice(start, text.indexOf('</details>', start));
    assert.match(form, new RegExp(`name="loanId" value="${north}"`));
    assert.match(
      form,
      new RegExp(`name="returnTo" value="/loans/${north}\\?saved=task#sec-tasks"`),
    );
    assert.match(form, new RegExp(`name="title"[^>]*value="${title}"`));
    assert.match(form, new RegExp(`name="dueOn"[^>]*value="${due}"`));
  }
  const reader = (await crawl(db, actors.northAnalyst, [`/loans/${north}`]))[`/loans/${north}`]!;
  assert.doesNotMatch(reader.text, /Start renewal deal|id="task-maturity"|Log a call/);
  assert.match(reader.text, /In 12 days/);
});
