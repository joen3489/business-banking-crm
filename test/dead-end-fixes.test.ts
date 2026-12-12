import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Harness } from './files-harness.ts';
import { close, get, post, signIn, start } from './files-harness.ts';

const TEAM_NOTE =
  'Special Assets also works this company (Omar Haddad). Talk to Omar Haddad before pitching new credit.';

function row<T>(harness: Harness, sql: string, ...params: string[]): T {
  return harness.db.prepare(sql).get(...params) as T;
}

function amberlight(harness: Harness) {
  const company = row<{ id: string }>(
    harness,
    "SELECT id FROM companies WHERE legal_name = 'Amberlight Property Partners'",
  );
  const mine = row<{ id: string }>(
    harness,
    `SELECT d.id FROM deals d JOIN users u ON u.id = d.owner_id
     WHERE d.company_id = ? AND u.display_name = 'Priya Nair'`,
    company.id,
  );
  const walled = row<{ id: string; amount_cents: number; next_step: string | null }>(
    harness,
    `SELECT d.id, d.amount_cents, d.next_step FROM deals d JOIN users u ON u.id = d.owner_id
     WHERE d.company_id = ? AND u.display_name = 'Omar Haddad'`,
    company.id,
  );
  return { companyId: company.id, dealId: mine.id, walled };
}

function dollars(cents: number): string {
  return (cents / 100).toLocaleString('en-US');
}

test('the other-team note shows under the title on the company and deal pages, and leaks no amounts', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  const { companyId, dealId, walled } = amberlight(harness);
  for (const path of [`/companies/${companyId}`, `/deals/${dealId}`]) {
    const text = await (await get(harness, priya, path)).text();
    assert.ok(text.includes(TEAM_NOTE), `${path} lacks the note`);
    assert.match(text, /class="relationship-banner"/);
    assert.ok(text.indexOf('relationship-banner') < text.indexOf('class="record"'));
    assert.ok(!text.includes(dollars(walled.amount_cents)), `${path} shows a walled amount`);
  }
  await close(harness);
});

test('the other-team note is talking point one on Meeting prep', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  const { companyId, walled } = amberlight(harness);
  const text = await (await get(harness, priya, `/companies/${companyId}/prep`)).text();
  const points = text.slice(text.indexOf('Talking points'));
  const first = /<li class="prep-flag[^"]*">\s*<strong>([^<]*)<\/strong>/.exec(points);
  assert.equal(first?.[1], TEAM_NOTE);
  assert.ok(!text.includes(dollars(walled.amount_cents)));
  await close(harness);
});

test('a company nobody else works shows no note, and another team is never named to those who cannot see it', async () => {
  const harness = await start();
  const tom = await signIn(harness, 'tom');
  const omar = await signIn(harness, 'omar');
  const { companyId } = amberlight(harness);
  const clean = row<{ id: string }>(
    harness,
    "SELECT id FROM companies WHERE legal_name = 'Ashgrove Orchards'",
  );
  const quiet = await (await get(harness, tom, `/companies/${clean.id}`)).text();
  assert.doesNotMatch(quiet, /relationship-banner/);
  const own = await (await get(harness, omar, `/companies/${companyId}`)).text();
  assert.doesNotMatch(own, /Special Assets also works/);
  await close(harness);
});

test('Spoke with defaults to the deal primary contact', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  const { dealId } = amberlight(harness);
  const deal = row<{ primary_contact_id: string | null }>(
    harness,
    'SELECT primary_contact_id FROM deals WHERE id = ?',
    dealId,
  );
  assert.ok(deal.primary_contact_id);
  const text = await (await get(harness, priya, `/deals/${dealId}`)).text();
  const select = /<select name="contactId"[^>]*>([\s\S]*?)<\/select>/.exec(text)?.[1] ?? '';
  assert.match(select, new RegExp(`value="${deal.primary_contact_id}"\\s+selected`));
  await close(harness);
});

test('Log a call or note is first in the New menu and logs onto the record with Saved', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  const today = await (await get(harness, priya, '/')).text();
  const menu = today.slice(today.indexOf('class="menu-items"'));
  assert.ok(menu.indexOf('Log a call or note') < menu.indexOf('>Relationship<'));
  const page = await get(harness, priya, '/activities/new?kind=meeting');
  assert.equal(page.status, 200);
  const text = await page.text();
  assert.match(text, /Who with/);
  assert.match(text, /action="\/activities\/log\/meeting"/);
  assert.match(text, /name="followUpWhen"/);
  assert.match(text, /name="occurredAt"[^>]*value="\d{4}-\d{2}-\d{2}T/);
  const contact = row<{ id: string }>(
    harness,
    "SELECT id FROM contacts WHERE display_name = 'Gideon Marsh'",
  );
  const saved = await post(harness, priya, '/activities/log/call', {
    contactId: contact.id,
    subject: 'Checked in',
    body: 'Talked about the line',
    followUpWhen: '',
  });
  assert.equal(saved.status, 303);
  const location = saved.headers.get('location') ?? '';
  assert.match(location, new RegExp(`^/contacts/${contact.id}\\?saved=log`));
  const record = await (await get(harness, priya, location)).text();
  assert.match(record, /<p class="notice" role="status">Saved\.<\/p>/);
  assert.match(record, /Checked in/);
  const plain = await (await get(harness, priya, `/contacts/${contact.id}`)).text();
  assert.doesNotMatch(plain, /role="status">Saved\./);
  await close(harness);
});

test('the log page puts the viewer own contacts first and is closed to analysts', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  const lena = await signIn(harness, 'lena');
  const text = await (await get(harness, priya, '/activities/new')).text();
  const list = /<datalist id="suggest-contactId[^"]*">([\s\S]*?)<\/datalist>/.exec(text)?.[1] ?? '';
  const options = [...list.matchAll(/<option value="([^"]*)"><\/option>/g)].map((m) => m[1]!);
  const first = options[0];
  assert.ok(first);
  const mine = harness.db
    .prepare(
      `SELECT c.display_name FROM contacts c JOIN users u ON u.id = c.owner_id
       WHERE u.display_name = 'Priya Nair' AND c.archived_at IS NULL`,
    )
    .all()
    .map((item) => String(item.display_name));
  assert.ok(mine.length > 0);
  assert.ok(
    mine.some((name) => first.startsWith(name)),
    `${first} is not one of Priya's`,
  );
  assert.equal((await get(harness, lena, '/activities/new')).status, 403);
  await close(harness);
});

test('the log page and picker name no walled deal or amount to another team', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  const { walled } = amberlight(harness);
  const text = await (await get(harness, priya, '/activities/new')).text();
  assert.ok(!text.includes(dollars(walled.amount_cents)));
  assert.doesNotMatch(text, /Special Assets/);
  await close(harness);
});

test('a banker sees shared sequences read-only on /sequences, with no link to Settings', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  const marcus = await signIn(harness, 'marcus');
  const text = await (await get(harness, priya, '/sequences')).text();
  assert.doesNotMatch(text, /href="\/admin\/sequences"/);
  assert.match(text, /Shared sequences/);
  assert.match(text, /<th[^>]*>Made by/);
  const shared = harness.db
    .prepare("SELECT name FROM sequences WHERE scope = 'shared' AND archived_at IS NULL")
    .all();
  assert.ok(shared.length > 0);
  for (const sequence of shared) {
    assert.ok(text.includes(String(sequence.name)));
  }
  const manager = await (await get(harness, marcus, '/sequences')).text();
  assert.match(manager, /href="\/admin\/sequences"/);
  await close(harness);
});

test('No access offers Back to Today first, and managers find the duplicates link on Companies', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  const marcus = await signIn(harness, 'marcus');
  const denied = await get(harness, priya, '/admin/sequences');
  assert.equal(denied.status, 403);
  const text = await denied.text();
  assert.match(text, /<a class="button primary" href="\/">Back to Today<\/a>/);
  const body = text.slice(text.indexOf('<main'));
  assert.ok(body.indexOf('Back to Today') < body.indexOf('Sign out'));
  const companies = await (await get(harness, marcus, '/companies')).text();
  assert.match(companies, /href="\/companies\/duplicates"/);
  const bankers = await (await get(harness, priya, '/companies')).text();
  assert.doesNotMatch(bankers, /href="\/companies\/duplicates"/);
  await close(harness);
});

test('logging from a deal returns to the deal even though Spoke with links its contact', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  const { dealId } = amberlight(harness);
  const deal = row<{ primary_contact_id: string }>(
    harness,
    'SELECT primary_contact_id FROM deals WHERE id = ?',
    dealId,
  );
  const saved = await post(harness, priya, '/activities/log/call', {
    dealId,
    contactId: deal.primary_contact_id,
    subject: 'Checked in',
  });
  assert.equal(saved.status, 303);
  assert.match(saved.headers.get('location') ?? '', new RegExp(`^/deals/${dealId}\\?saved=log`));
  await close(harness);
});
