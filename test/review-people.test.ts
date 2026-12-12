import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { abandonStaleLookups } from '../src/enrichment/lookup.ts';
import { lookupCompany } from '../src/enrichment/lookup.ts';
import { actorOf, companyId } from './enrichment-harness.ts';
import type { Behavior } from './enrichment-harness.ts';
import {
  BRINDLE,
  COBALT,
  closers,
  emailsOf,
  found,
  peopleRow,
  people,
  runtime,
  setup,
} from './enrichment-people-harness.ts';
import { run } from './helpers.ts';
import type { Demo } from './tableau-harness.ts';

afterEach(() => {
  closers.splice(0).forEach((close) => close());
});

const units = (demo: Demo): number =>
  (
    demo.db.prepare('SELECT COALESCE(SUM(units), 0) AS n FROM enrichment_usage').get() as {
      n: number;
    }
  ).n;

const matchCalls = (apollo: { seen: { url: URL }[] }): number =>
  apollo.seen.filter((request) => request.url.pathname.endsWith('/people/match')).length;

function archive(demo: Demo, id: string): void {
  const row = demo.db.prepare('SELECT version FROM contacts WHERE id = ?').get(id) as {
    version: number;
  };
  run(demo.db, actorOf(demo, 'marcus'), 'contact.archive', { id }, row.version);
}

test('an archived Apollo contact is known: no match call, no credit, no new contact', async () => {
  const { demo, apollo } = await setup();
  const marcus = actorOf(demo, 'marcus');
  await people(demo, marcus, BRINDLE);
  const [victim] = found(demo, BRINDLE);
  assert.ok(victim);
  archive(demo, victim.id);
  const before = { units: units(demo), contacts: found(demo, BRINDLE).length };
  apollo.seen.length = 0;
  await people(demo, marcus, BRINDLE);
  assert.equal(matchCalls(apollo), 0, 'no match call for anyone already known, archived or not');
  assert.equal(units(demo), before.units, 'no credit was used');
  assert.equal(found(demo, BRINDLE).length, before.contacts, 'no new contact was created');
});

test('an archived contact with the same work email gets the Possible match note, and nothing is created', async () => {
  const { demo } = await setup();
  const imani = demo.db
    .prepare("SELECT id FROM contacts WHERE display_name = 'Imani Okoro'")
    .get() as { id: string };
  archive(demo, imani.id);
  const before = demo.db.prepare('SELECT count(*) AS n FROM contacts').get() as { n: number };
  await people(demo, actorOf(demo, 'marcus'), COBALT);
  const after = demo.db.prepare('SELECT count(*) AS n FROM contacts').get() as { n: number };
  assert.equal(after.n - before.n, 3, 'Riley, Sam and Pat; not a second Imani');
  const notes = demo.db
    .prepare('SELECT reason FROM contact_possible_matches WHERE contact_id = ?')
    .all(imani.id);
  assert.equal(notes.length, 1, 'the note is on the archived contact');
});

test('a lookup ended while it was matching keeps the credits already charged and does not throw', async () => {
  let seen = 0;
  const holder: { demo?: Demo } = {};
  const behavior: Behavior = (request) => {
    if (request.url.pathname.endsWith('/people/match')) {
      seen += 1;
      if (seen === 3 && holder.demo) {
        abandonStaleLookups(holder.demo.db);
      }
    }
  };
  const { demo, apollo } = await setup(behavior);
  holder.demo = demo;
  const summaries = await people(demo, actorOf(demo, 'marcus'), BRINDLE);
  assert.equal(summaries.length, 2, 'the lookup came back instead of throwing');
  const row = peopleRow(demo);
  assert.equal(row.outcome, 'error');
  assert.equal(row.units, 2, 'the two matches that had returned are on the row');
  assert.equal(units(demo), 1 + 2, 'the company credit and the two match credits are counted');
  assert.equal(matchCalls(apollo), 3, 'no match is made after the lookup was ended');
});

/** A match answer for each slot of Brindle Creek's four demo people, set by `shape`. */
function matches(shape: (slot: string) => Record<string, unknown>): Behavior {
  return (request, response) => {
    if (!request.url.pathname.endsWith('/people/match')) {
      return false;
    }
    const id = request.url.searchParams.get('id') ?? '';
    const slot = id.slice(-1);
    const person = {
      first_name: `Slot${slot}`,
      last_name: 'Person',
      title: 'Owner',
      email_status: 'verified',
      city: 'Dayton',
      state: 'OH',
      ...shape(slot),
    };
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ person, match_confidence: 'high' }));
    return true;
  };
}

function byName(demo: Demo, company: string) {
  return new Map(found(demo, company).map((contact) => [contact.display_name, contact]));
}

test('emails at free-mail domains are dropped, and with a company domain only that domain or a subdomain is kept', async () => {
  const emails: Record<string, string> = {
    '0': 'owner@brindlecreek.test',
    '1': 'someone@gmail.com',
    '2': 'stranger@other-company.test',
    '3': 'pat@mail.brindlecreek.test',
  };
  const { demo } = await setup(matches((slot) => ({ email: emails[slot] })));
  const marcus = actorOf(demo, 'marcus');
  const company = companyId(demo, BRINDLE);
  await lookupCompany(demo.db, runtime(), marcus, company, ['apollo']);
  demo.db
    .prepare("UPDATE companies SET website_domain = 'brindlecreek.test' WHERE id = ?")
    .run(company);
  await people(demo, marcus, BRINDLE);
  const made = byName(demo, BRINDLE);
  const kept = (slot: string) => emailsOf(demo, made.get(`Slot${slot} Person`)?.id ?? '');
  assert.deepEqual(kept('0'), ['owner@brindlecreek.test']);
  assert.deepEqual(kept('1'), [], 'a free-mail address is not a work email');
  assert.deepEqual(kept('2'), [], "another company's domain is not this company's");
  assert.deepEqual(kept('3'), ['pat@mail.brindlecreek.test'], 'a subdomain is accepted');
});

test('with no company domain any address that is not free mail is kept', async () => {
  const emails: Record<string, string> = {
    '0': 'owner@brindlecreek.test',
    '1': 'someone@gmail.com',
    '2': 'a@outlook.com',
    '3': 'b@yahoo.com',
  };
  const { demo } = await setup(matches((slot) => ({ email: emails[slot] })));
  await people(demo, actorOf(demo, 'marcus'), BRINDLE);
  const made = byName(demo, BRINDLE);
  const kept = (slot: string) => emailsOf(demo, made.get(`Slot${slot} Person`)?.id ?? '');
  assert.deepEqual(kept('0'), ['owner@brindlecreek.test']);
  for (const slot of ['1', '2', '3']) {
    assert.deepEqual(kept(slot), [], `slot ${slot} is free mail`);
  }
});

test('a LinkedIn address is kept only as https on linkedin.com or one of its subdomains', async () => {
  const links: Record<string, string> = {
    '0': 'https://www.linkedin.com/in/a',
    '1': 'http://linkedin.com/in/b',
    '2': 'javascript:alert(1)',
    '3': 'https://linkedin.com.evil.test/in/d',
  };
  const { demo } = await setup(matches((slot) => ({ linkedin_url: links[slot] })));
  await people(demo, actorOf(demo, 'marcus'), BRINDLE);
  const made = byName(demo, BRINDLE);
  const link = (slot: string) =>
    (made.get(`Slot${slot} Person`) as unknown as { linkedin_url: string | null }).linkedin_url;
  assert.equal(link('0'), 'https://www.linkedin.com/in/a');
  for (const slot of ['1', '2', '3']) {
    assert.equal(link(slot), null, `slot ${slot} is not an https LinkedIn address`);
  }
});

test('a title in the search that looks like an account number is not kept in a Possible match note', async () => {
  let dirty = false;
  const behavior: Behavior = (request, response) => {
    if (!dirty || !request.url.pathname.endsWith('/api_search')) {
      return false;
    }
    const hits = [0, 1, 2, 3].map((slot) => ({
      id: `demo-person-001-${slot}`,
      first_name: 'X',
      last_name_obfuscated: 'Xx***',
      title: 'Owner, routing number 021000021',
      has_email: true,
    }));
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ total_entries: 4, people: hits }));
    return true;
  };
  const { demo } = await setup(behavior);
  const marcus = actorOf(demo, 'marcus');
  await people(demo, marcus, BRINDLE);
  demo.db.prepare("UPDATE contacts SET found_by = NULL WHERE found_by = 'apollo'").run();
  dirty = true;
  await people(demo, marcus, BRINDLE);
  const notes = demo.db.prepare('SELECT found_title FROM contact_possible_matches').all() as {
    found_title: string;
  }[];
  assert.ok(notes.length > 0, 'the held contacts got notes');
  assert.deepEqual(
    notes.filter((note) => note.found_title !== ''),
    [],
    'no sensitive title was stored',
  );
});

test('Apollo contacts made by an earlier lookup at this company get no Possible match note on a re-run', async () => {
  const { demo } = await setup();
  const marcus = actorOf(demo, 'marcus');
  await people(demo, marcus, BRINDLE);
  await people(demo, marcus, BRINDLE);
  const notes = demo.db.prepare('SELECT count(*) AS n FROM contact_possible_matches').get() as {
    n: number;
  };
  assert.equal(notes.n, 0);
});

test('the people endpoints answer a 422 with their own sentence', async () => {
  const behavior: Behavior = (request, response) => {
    if (!request.url.pathname.endsWith('/api_search')) {
      return false;
    }
    response.statusCode = 422;
    response.end('{}');
    return true;
  };
  const { demo } = await setup(behavior);
  await people(demo, actorOf(demo, 'marcus'), BRINDLE);
  assert.equal(peopleRow(demo).message, 'Apollo could not read that request');
});
