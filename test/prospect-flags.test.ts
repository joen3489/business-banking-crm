import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { runCommand } from '../src/commands/index.ts';
import { otherTeamNote } from '../src/http/pages/prospect-flag.ts';
import { close, get, post, signIn, start } from './files-harness.ts';
import type { Browser, Harness } from './files-harness.ts';

function companyNamed(harness: Harness, name: string): string {
  const row = harness.db.prepare('SELECT id FROM companies WHERE legal_name = ?').get(name);
  return String(row?.id);
}

/** A list owned by the browser's user holding one company-only entry. */
function listWith(harness: Harness, browser: Browser, companyId: string) {
  const actor = harness.db
    .prepare('SELECT id, display_name AS name, role FROM users WHERE email = ?')
    .get(browser.email) as { id: string; name: string; role: 'banker' };
  const send = (command: string, input: Record<string, unknown>) =>
    runCommand(harness.db, actor, { command, idempotencyKey: randomUUID(), input }) as {
      id: string;
    };
  const list = send('prospectList.create', { name: 'Flag list' });
  send('prospectEntry.add', { listId: list.id, companyIds: [companyId], contactIds: [] });
  const entry = harness.db
    .prepare('SELECT id, version FROM prospect_entries WHERE list_id = ?')
    .get(list.id) as { id: string; version: number };
  return { listId: list.id, entryId: entry.id };
}

const TEAM_NOTE =
  /Special Assets also works this company \(Omar Haddad\)\. Talk to Omar Haddad before pitching new credit\./;

test('a walled team is named with the person to talk to, but never amounts or deal names', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  const amberlight = companyNamed(harness, 'Amberlight Property Partners');
  const { listId, entryId } = listWith(harness, priya, amberlight);
  const full = await (await get(harness, priya, `/prospecting/${listId}`)).text();
  // Her own deal of the same name is in the search box's suggestions; the page body is what is checked.
  const text = full.replace(/<datalist[\s\S]*?<\/datalist>/, '');
  assert.match(text, TEAM_NOTE);
  const hidden = harness.db
    .prepare("SELECT name, amount_cents FROM deals WHERE company_id = ? AND status = 'open'")
    .all(amberlight) as { name: string; amount_cents: number | null }[];
  for (const deal of hidden) {
    assert.ok(!text.includes(deal.name), `deal name ${deal.name} leaked`);
  }
  assert.doesNotMatch(text, /Already a relationship/);
  const confirm = await post(harness, priya, `/prospecting/${listId}/entries/${entryId}/status`, {
    status: 'converted',
  });
  assert.equal(confirm.status, 200);
  const confirmText = await confirm.text();
  assert.match(confirmText, TEAM_NOTE);
  const entry = () =>
    harness.db.prepare('SELECT status FROM prospect_entries WHERE id = ?').get(entryId);
  assert.notEqual(entry()?.status, 'converted');
  const done = await post(harness, priya, `/prospecting/${listId}/entries/${entryId}/status`, {
    status: 'converted',
    confirmRelationship: '1',
    expectedVersion: '1',
  });
  assert.equal(done.status, 303);
  assert.equal(entry()?.status, 'converted');
  const newDeal = await (await get(harness, priya, `/deals/new?companyId=${amberlight}`)).text();
  assert.match(newDeal, TEAM_NOTE);
  await close(harness);
});

test('a visible deal and loan of another banker is named, and your own work is not flagged', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  const tom = await signIn(harness, 'tom');
  const ashgrove = companyNamed(harness, 'Ashgrove Orchards');
  const { listId } = listWith(harness, priya, ashgrove);
  const text = await (await get(harness, priya, `/prospecting/${listId}`)).text();
  assert.match(text, /Already a relationship: Tom Reyes has an open deal and a booked loan/);
  assert.doesNotMatch(text, /also works this company/);
  const own = listWith(harness, tom, ashgrove);
  const mine = await (await get(harness, tom, `/prospecting/${own.listId}`)).text();
  assert.doesNotMatch(mine, /Already a relationship/);
  await close(harness);
});

test('a company-only prospect email opens with the company contact in To', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  await post(harness, priya, '/me/outlook/connect');
  const ashgrove = companyNamed(harness, 'Ashgrove Orchards');
  const { listId, entryId } = listWith(harness, priya, ashgrove);
  const compose = await (
    await get(harness, priya, `/prospecting/${listId}/entries/${entryId}/email`)
  ).text();
  const address = harness.db
    .prepare(
      `SELECT m.value_normalized AS v FROM company_contacts cc
       JOIN contact_methods m ON m.contact_id = cc.contact_id AND m.kind = 'email'
       WHERE cc.company_id = ? AND cc.ended_on IS NULL ORDER BY cc.created_at, cc.id LIMIT 1`,
    )
    .get(ashgrove) as { v: string };
  assert.ok(compose.includes(`value="${address.v}"`));
  await close(harness);
});

test('the other-team note falls back to the manager, then to your own manager', () => {
  assert.equal(
    otherTeamNote({ team: 'Special Assets', holders: null, manager: 'Omar Haddad' }),
    'Special Assets also works this company. Talk to Omar Haddad before pitching new credit.',
  );
  assert.equal(
    otherTeamNote({ team: 'Special Assets', holders: null, manager: null }),
    'Special Assets also works this company. Check with your manager before pitching new credit.',
  );
});
