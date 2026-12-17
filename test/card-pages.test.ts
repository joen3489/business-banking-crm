import assert from 'node:assert/strict';
import { test } from 'node:test';
import { eventChoices } from '../src/http/card-data.ts';
import { newCardPage } from '../src/http/pages/card-new.ts';
import { count, freshDatabase, run } from './helpers.ts';
import { close, get, post, signIn, start } from './files-harness.ts';
import type { Browser, Harness } from './files-harness.ts';

const SAMPLE = `Wes Hartigan
Operations Manager
Brindle Creek Bakery
418 Wayne Ave
Dayton, OH 45402
M 937-555-0177
wes.hartigan@brindlecreekbakery.test`;

function eventId(harness: Harness, name: string): string {
  const row = harness.db.prepare('SELECT id FROM events WHERE name = ?').get(name) as {
    id: string;
  };
  return row.id;
}

async function readCard(harness: Harness, who: Browser, cardText: string, fields = {}) {
  return post(harness, who, '/cards/read', { cardText, companyId: '', ...fields });
}

test('the card form works for writers only, and the sample card appears in demo mode only', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  const page = await (await get(harness, priya, '/cards/new')).text();
  assert.match(page, /Read card/);
  assert.match(page, /Try a sample card/);
  assert.match(page, /Live Text/);
  assert.match(await (await get(harness, priya, '/cards/new?sample=1')).text(), /Wes Hartigan/);
  assert.match(await (await get(harness, priya, '/')).text(), /href="\/cards\/new"/);
  const lena = await signIn(harness, 'lena');
  assert.equal((await get(harness, lena, '/cards/new')).status, 403);
  assert.equal((await readCard(harness, lena, SAMPLE)).status, 403);
  const db = freshDatabase();
  const plain = newCardPage(db, {
    today: '2026-12-11',
    companyId: '',
    sample: false,
    demo: false,
    filesOn: false,
    ocrOn: false,
  });
  assert.doesNotMatch(plain.toString(), /sample card/);
  await close(harness);
});

test('reading a card shows every field to edit, the matched company, and writes nothing', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  const before = count(harness.db, 'contacts') + count(harness.db, 'activities');
  const reply = await readCard(harness, priya, SAMPLE, {
    eventId: eventId(harness, 'Chamber of Commerce breakfast'),
  });
  assert.equal(reply.status, 200);
  const body = await reply.text();
  assert.match(body, /name="firstName"[^>]*value="Wes"/);
  assert.match(body, /name="lastName"[^>]*value="Hartigan"/);
  assert.match(body, /name="email0"[^>]*value="wes.hartigan@brindlecreekbakery.test"/);
  assert.match(body, /name="phone0"[^>]*value="M 937-555-0177"|value="937-555-0177"/);
  assert.match(body, /value="Brindle Creek Bakery"/, 'the company the domain points at is chosen');
  assert.match(body, /name="followUp"[^>]*checked/);
  assert.match(body, /Follow up with Wes Hartigan/);
  assert.equal(count(harness.db, 'contacts') + count(harness.db, 'activities'), before);
  await close(harness);
});

test('a likely existing contact is offered, chosen by default only for the same email, never merged', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  const person = harness.db
    .prepare(
      `SELECT c.id, m.value FROM contacts c JOIN contact_methods m ON m.contact_id = c.id
       WHERE m.kind = 'email' ORDER BY c.id LIMIT 1`,
    )
    .get() as { id: string; value: string };
  const same = await (await readCard(harness, priya, `Someone Else\n${person.value}`)).text();
  assert.match(same, new RegExp(`name="contactId" value="${person.id}" checked`));
  assert.match(same, /Same email/);
  const name = harness.db
    .prepare(
      `SELECT c.first_name AS first, c.last_name AS last, cc.company_id AS company FROM contacts c
       JOIN company_contacts cc ON cc.contact_id = c.id ORDER BY c.id LIMIT 1`,
    )
    .get() as { first: string; last: string; company: string };
  const byName = await readCard(harness, priya, `${name.first} ${name.last}\nOwner`, {
    companyId: name.company,
  });
  const text = await byName.text();
  assert.match(text, /Same name at this company/);
  assert.match(text, /name="contactId" value="new" checked/);
  const none = await (await readCard(harness, priya, 'Zed Nobody\nzed@nowhere.example')).text();
  assert.doesNotMatch(none, /already in the CRM/);
  await close(harness);
});

const REVIEWED = {
  firstName: 'Wes',
  lastName: 'Hartigan',
  title: 'Operations Manager',
  email0: 'wes.hartigan@brindlecreekbakery.test',
  phone0: '937-555-0177',
  phoneLabel0: 'mobile',
  contactId: '',
  companyId: '',
  companyLegalName: 'Hartigan Test Holdings',
  note: 'Wants a line of credit',
  followUp: 'on',
  followUpOn: '2026-12-15',
  followUpTitle: 'Follow up with Wes Hartigan',
  newEventName: '',
  newEventDate: '2026-12-11',
};

test('saving a card lands on the contact with the notice, the meeting, the event link and the task', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  const chamber = eventId(harness, 'Chamber of Commerce breakfast');
  const saved = await post(harness, priya, '/cards', { ...REVIEWED, eventId: chamber });
  assert.equal(saved.status, 303);
  const location = saved.headers.get('location') ?? '';
  assert.match(location, /^\/contacts\/[^?]+\?cardSaved=2026-12-15$/);
  const page = await (await get(harness, priya, location)).text();
  assert.match(page, /Card saved\. Follow-up due Dec 15, 2026\./);
  assert.match(page, /Met at Chamber of Commerce breakfast on/);
  assert.match(page, new RegExp(`href="/events/${chamber}"`));
  assert.match(page, /Wants a line of credit/);
  const task = harness.db
    .prepare("SELECT due_on, owner_id FROM tasks WHERE title = 'Follow up with Wes Hartigan'")
    .get() as { due_on: string; owner_id: string };
  assert.equal(task.due_on, '2026-12-15');
  const event = await (await get(harness, priya, `/events/${chamber}`)).text();
  assert.match(event, /Wes Hartigan/);
  assert.match(event, /Open<\/span>\s*<a href="\/tasks\/[^"]+">Follow-up due Dec 15, 2026<\/a>/);
  await close(harness);
});

test('a new event added on the card form is created with the card, and the first save of a name works once', async () => {
  const harness = await start();
  const tom = await signIn(harness, 'tom');
  const fields = {
    ...REVIEWED,
    eventId: '',
    newEventName: 'Rotary lunch',
    newEventDate: '2026-12-10',
  };
  const saved = await post(harness, tom, '/cards', fields);
  assert.equal(saved.status, 303);
  const row = harness.db
    .prepare("SELECT held_on FROM events WHERE name = 'Rotary lunch'")
    .get() as {
    held_on: string;
  };
  assert.equal(row.held_on, '2026-12-10');
  await close(harness);
});

test('a refused card keeps what the banker typed and shows the usual message', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  const contacts = count(harness.db, 'contacts');
  const refusedText = await readCard(harness, priya, 'Pat Lee\nRouting 021000021\npat@lee.example');
  assert.equal(refusedText.status, 400);
  const first = await refusedText.text();
  assert.match(
    first,
    /Couldn&#39;t save Or paste the card&#39;s text: this looks like an account or routing number\./,
  );
  assert.match(first, /Pat Lee/, 'the pasted text is kept');
  const refusedNote = await post(harness, priya, '/cards', {
    ...REVIEWED,
    firstName: 'Kept Name',
    note: 'Account number 4417123456789',
  });
  assert.equal(refusedNote.status, 400);
  const second = await refusedNote.text();
  assert.match(
    second,
    /Couldn&#39;t save Note[^:]*: this looks like an account or routing number\./,
  );
  assert.match(second, /value="Kept Name"/);
  assert.equal(count(harness.db, 'contacts'), contacts);
  const empty = await readCard(harness, priya, '   ');
  assert.equal(empty.status, 400);
  await close(harness);
});

test('a duplicate company name asks to create anyway; a chosen existing contact is added to, not copied', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  const company = harness.db
    .prepare('SELECT legal_name FROM companies ORDER BY id LIMIT 1')
    .get() as { legal_name: string };
  const refused = await post(harness, priya, '/cards', {
    ...REVIEWED,
    companyLegalName: company.legal_name,
  });
  assert.equal(refused.status, 409);
  assert.match(await refused.text(), /Create anyway/);
  const person = harness.db.prepare('SELECT id FROM contacts ORDER BY id LIMIT 1').get() as {
    id: string;
  };
  const contacts = count(harness.db, 'contacts');
  const added = await post(harness, priya, '/cards', {
    ...REVIEWED,
    contactId: person.id,
    companyLegalName: '',
  });
  assert.equal(added.status, 303);
  assert.equal(count(harness.db, 'contacts'), contacts);
  assert.match(added.headers.get('location') ?? '', new RegExp(`^/contacts/${person.id}`));
  await close(harness);
});

test('the event picker lists the last 60 days first, then older events by name; archived ones are left out', () => {
  const db = freshDatabase();
  const admin = { id: 'test-admin', name: 'Test Admin', role: 'admin' } as const;
  const banker = { id: 'test-banker', name: 'Test Banker', role: 'banker' } as const;
  for (const [name, heldOn] of [
    ['Alpha summit', '2026-06-01'],
    ['Zulu fair', '2026-12-01'],
    ['Mike expo', '2026-12-08'],
    ['Bravo forum', '2026-05-01'],
  ] as const) {
    run(db, banker, 'event.create', { name, heldOn });
  }
  const hidden = run(db, banker, 'event.create', { name: 'Hidden', heldOn: '2026-12-09' });
  run(db, admin, 'event.archive', { id: hidden.id }, 1);
  assert.deepEqual(
    eventChoices(db, '2026-12-11').map((event) => event.name),
    ['Mike expo', 'Zulu fair', 'Alpha summit', 'Bravo forum'],
  );
});

const BRODY = `Dana Brody
Owner
Brody Landscape Supply
2210 Canal Rd, Toledo OH
dana@brodylandscape.test`;

test('the review page fills the company and address, and keeps the rest behind one fold', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  const body = await (await readCard(harness, priya, BRODY)).text();
  assert.match(body, /name="companyLegalName"[^>]*value="Brody Landscape Supply"/);
  assert.match(body, /name="street"[^>]*value="2210 Canal Rd"/);
  assert.match(body, /name="city"[^>]*value="Toledo"/);
  assert.match(body, /name="state"[^>]*value="OH"/);
  const fold = body.indexOf('class="terms-fold card-more"');
  assert.ok(fold > 0, 'one fold');
  for (const name of ['firstName', 'lastName', 'title', 'email0', 'phone0', 'companyLegalName']) {
    assert.ok(body.indexOf(`name="${name}"`) < fold, `${name} shows before the fold`);
  }
  for (const name of ['street', 'note', 'newEventName', 'followUpOn', 'phoneLabel0']) {
    assert.ok(body.indexOf(`name="${name}"`) > fold, `${name} is inside the fold`);
  }
  await close(harness);
});

test('Save and scan another keeps the event and returns to an empty card form', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  const chamber = eventId(harness, 'Chamber of Commerce breakfast');
  const contacts = count(harness.db, 'contacts');
  const saved = await post(harness, priya, '/cards', {
    ...REVIEWED,
    eventId: chamber,
    another: '1',
  });
  assert.equal(saved.status, 303);
  const location = saved.headers.get('location') ?? '';
  assert.match(location, /^\/cards\/new\?/);
  assert.equal(count(harness.db, 'contacts'), contacts + 1);
  const form = await (await get(harness, priya, location)).text();
  assert.match(form, /Saved Wes Hartigan\. Next card\./);
  assert.match(form, new RegExp(`<option value="${chamber}" selected`));
  assert.doesNotMatch(form, /Wants a line of credit/);
  const plain = await (await get(harness, priya, '/cards/new')).text();
  assert.doesNotMatch(plain, /Next card\./);
  const review = await (await readCard(harness, priya, SAMPLE)).text();
  assert.match(review, /name="another" value="1"/);
  assert.match(review, /Save and scan another/);
  await close(harness);
});

test('the button says Add a card until photo reading is on, then Scan card', () => {
  const db = freshDatabase();
  const options = {
    today: '2026-12-11',
    companyId: '',
    sample: false,
    demo: false,
    filesOn: false,
  };
  const off = newCardPage(db, { ...options, ocrOn: false }).toString();
  assert.match(off, /<span>Add a card<\/span>/);
  assert.match(off, /Live Text/);
  assert.doesNotMatch(off, /Scan card/);
  const on = newCardPage(db, { ...options, ocrOn: true }).toString();
  assert.match(on, /<span>Scan card<\/span>/);
});
