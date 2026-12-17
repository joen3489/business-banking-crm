import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { companyId } from './enrichment-harness.ts';
import { setup } from './tableau-harness.ts';
import { startApp } from './tableau-http.ts';

const closers: (() => void)[] = [];

afterEach(() => {
  closers.splice(0).forEach((close) => close());
});

const COBALT = 'Cobalt Ridge Machining';

async function boot() {
  const demo = setup();
  const app = await startApp(demo);
  closers.push(app.close);
  const company = companyId(demo, COBALT);
  const marcus = await app.signIn('marcus');
  const done = await app.post(marcus, `/companies/${company}/enrich`, {
    provider: 'apollo',
    people: '1',
  });
  assert.equal(done.status, 303);
  const found = demo.db
    .prepare(
      "SELECT id, display_name FROM contacts WHERE found_by = 'apollo' ORDER BY display_name",
    )
    .all() as { id: string; display_name: string }[];
  return { demo, app, company, marcus, found };
}

test('people found by Apollo are marked on the company page, the contact page and the contact list', async () => {
  const { app, company, marcus, found, demo } = await boot();
  assert.ok(found.length >= 3);
  const companyPage = await (await app.get(marcus, `/companies/${company}`)).text();
  assert.match(companyPage, /Found by Apollo, not yet met/);
  const contact = found[0]!;
  const page = await (await app.get(marcus, `/contacts/${contact.id}`)).text();
  assert.match(page, /Found by Apollo, not yet met/);
  assert.match(page, new RegExp(`action="/contacts/${contact.id}/met"`));
  assert.match(page, new RegExp(`action="/contacts/${contact.id}/purpose"`));
  const list = await (await app.get(marcus, '/contacts?found=apollo')).text();
  assert.match(list, new RegExp(contact.display_name));
  const other = demo.db
    .prepare('SELECT display_name FROM contacts WHERE found_by IS NULL ORDER BY id LIMIT 1')
    .get() as { display_name: string };
  // The list itself, not the New menu's Recent links, which can name any contact opened earlier.
  const main = list.slice(list.indexOf('<main'));
  assert.doesNotMatch(main, new RegExp(other.display_name), 'only the unmet Apollo contacts');
});

test('marking met removes the marker and the filter entry; a banker does the same through the page', async () => {
  const { app, marcus, found } = await boot();
  const priya = await app.signIn('priya');
  const contact = found[0]!;
  const done = await app.post(priya, `/contacts/${contact.id}/met`, {
    idempotencyKey: 'met-1',
    expectedVersion: '1',
  });
  assert.equal(done.status, 303);
  const page = await (await app.get(marcus, `/contacts/${contact.id}`)).text();
  assert.doesNotMatch(page, /Found by Apollo, not yet met/);
  assert.match(page, /Met by/);
  const list = await (await app.get(marcus, '/contacts?found=apollo')).text();
  // The list itself, not the New menu's Recent links (the contact's page was opened above).
  assert.doesNotMatch(list.slice(list.indexOf('<main')), new RegExp(contact.display_name));
});

test('a business purpose through the page lifts the guard and is shown with who wrote it', async () => {
  const { app, marcus, found } = await boot();
  const contact = found[1]!;
  const done = await app.post(marcus, `/contacts/${contact.id}/purpose`, {
    idempotencyKey: 'purpose-1',
    expectedVersion: '1',
    reason: 'Referred by the owner to discuss a treasury management review',
  });
  assert.equal(done.status, 303);
  const page = await (await app.get(marcus, `/contacts/${contact.id}`)).text();
  assert.match(page, /treasury management review/);
  const short = await app.post(marcus, `/contacts/${contact.id}/purpose`, {
    idempotencyKey: 'purpose-2',
    expectedVersion: '2',
    reason: 'short',
  });
  assert.ok(short.status >= 400 && short.status < 500);
});

test('the panel offers People (Apollo) to a manager, a banker cannot start one, and settings show the people units', async () => {
  const { app, company, marcus, demo } = await boot();
  const panel = await (await app.get(marcus, `/companies/${company}`)).text();
  assert.match(panel, /name="people" value="1"/);
  const priya = await app.signIn('priya');
  const before = (
    demo.db.prepare('SELECT count(*) AS n FROM enrichment_lookups').get() as { n: number }
  ).n;
  const refused = await app.post(priya, `/companies/${company}/enrich`, {
    provider: 'apollo',
    people: '1',
  });
  assert.equal(refused.status, 403);
  const after = (
    demo.db.prepare('SELECT count(*) AS n FROM enrichment_lookups').get() as { n: number }
  ).n;
  assert.equal(after, before);
  const bankerPage = await (await app.get(priya, `/companies/${company}`)).text();
  assert.doesNotMatch(bankerPage, /name="people"/);
  const dana = await app.signIn('dana');
  const settings = await (await app.get(dana, '/admin/enrichment')).text();
  assert.match(settings, /Apollo people lookups used [1-9]\d* of this month/);
});

test('a person Apollo finds with a work email already in the CRM becomes a Possible match note on that contact', async () => {
  const { app, marcus, demo } = await boot();
  const note = demo.db.prepare('SELECT contact_id FROM contact_possible_matches LIMIT 1').get() as
    { contact_id: string } | undefined;
  assert.ok(note, 'the demo plants one duplicate at Cobalt Ridge Machining');
  const page = await (await app.get(marcus, `/contacts/${note.contact_id}`)).text();
  assert.match(page, /Possible match/);
  const total = demo.db
    .prepare('SELECT count(*) AS n FROM contacts WHERE display_name = ?')
    .get('Imani Okoro') as { n: number };
  assert.equal(total.n, 1, 'no second contact and no merge');
});
