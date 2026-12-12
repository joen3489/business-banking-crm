import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { afterEach, test } from 'node:test';
import { runCommand } from '../src/commands/index.ts';
import type { Behavior } from './enrichment-harness.ts';
import { actorOf } from './enrichment-harness.ts';
import {
  BRINDLE,
  COBALT,
  closers,
  emailsOf,
  found,
  people,
  peopleRow,
  setup,
} from './enrichment-people-harness.ts';

afterEach(() => {
  closers.splice(0).forEach((close) => close());
});

test('a people lookup runs the company lookup first, then a free search and one match per person, sending only ids', async () => {
  const { demo, apollo } = await setup();
  const marcus = actorOf(demo, 'marcus');
  const summaries = await people(demo, marcus, COBALT);
  assert.deepEqual(
    summaries.map((summary) => [summary.provider, summary.people ?? false, summary.outcome]),
    [
      ['apollo', false, 'ok'],
      ['apollo', true, 'ok'],
    ],
  );
  const paths = apollo.seen.map((request) => `${request.method} ${request.url.pathname}`);
  assert.deepEqual(paths, [
    'GET /api/v1/organizations/enrich',
    'POST /api/v1/mixed_people/api_search',
    ...Array<string>(4).fill('POST /api/v1/people/match'),
  ]);
  const [, search, ...matches] = apollo.seen;
  assert.equal(search?.headers['x-api-key'], 'demo-apollo-key');
  assert.equal(search?.body, '', 'the parameters are in the query string');
  const params = search!.url.searchParams;
  assert.deepEqual([...new Set(params.keys())].sort(), [
    'organization_ids[]',
    'page',
    'per_page',
    'person_seniorities[]',
    'person_titles[]',
  ]);
  assert.equal(params.get('organization_ids[]'), 'demo-org-002');
  assert.equal(params.get('per_page'), '25');
  assert.deepEqual(params.getAll('person_seniorities[]'), [
    'owner',
    'founder',
    'c_suite',
    'partner',
    'vp',
    'head',
    'director',
  ]);
  assert.ok(params.getAll('person_titles[]').includes('controller'));
  for (const match of matches) {
    assert.deepEqual([...match.url.searchParams.keys()].sort(), ['id', 'reveal_personal_emails']);
    assert.equal(match.url.searchParams.get('reveal_personal_emails'), 'false');
    assert.equal(match.body, '');
    assert.doesNotMatch(match.url.search, /phone|personal_emails=true/);
  }
  const order = matches.map((match) => match.url.searchParams.get('id'));
  assert.deepEqual(
    order,
    ['demo-person-002-3', 'demo-person-002-2', 'demo-person-002-1', 'demo-person-002-0'],
    'owner, then chief financial officer, then controller, then VP',
  );
  const row = peopleRow(demo);
  assert.deepEqual(JSON.parse(String(row.sent_json)), {
    organization_id: 'demo-org-002',
    person_ids: order.join(', '),
  });
});

test('each matched person becomes a contact at the company, marked found by Apollo, with a source record', async () => {
  const { demo } = await setup();
  const marcus = actorOf(demo, 'marcus');
  await people(demo, marcus, BRINDLE);
  const contacts = found(demo, BRINDLE);
  assert.deepEqual(
    contacts.map((contact) => contact.display_name),
    ['Jordan Fakename', 'Pat Placeholder', 'Riley Testcase', 'Sam Sample'],
  );
  for (const contact of contacts) {
    assert.equal(contact.met_at, null);
    assert.equal(contact.created_by, marcus.id);
    assert.equal(contact.version, 1);
    const source = demo.db
      .prepare('SELECT * FROM source_records WHERE id = ?')
      .get(contact.source_record_id ?? '') as Record<string, string>;
    assert.equal(source.source_system, 'enrichment:apollo');
    assert.equal(source.source_key, `person:${contact.apollo_person_id}`);
    assert.equal(source.record_id, contact.id);
    assert.equal(source.record_type, 'contact');
  }
  const pat = contacts.find((contact) => contact.display_name === 'Pat Placeholder')!;
  assert.deepEqual(emailsOf(demo, pat.id), [
    'pat.placeholder.brindlecreekbakery@brindlecreekbakery.test',
  ]);
  const role = demo.db
    .prepare('SELECT role FROM company_contacts WHERE contact_id = ?')
    .get(pat.id) as { role: string };
  assert.equal(role.role, 'owner');
  const jordan = contacts.find((contact) => contact.display_name === 'Jordan Fakename')!;
  assert.deepEqual(emailsOf(demo, jordan.id), [], 'an unverified email is not kept');
  const audit = demo.db
    .prepare("SELECT count(*) AS n FROM audit_log WHERE record_type = 'contact' AND record_id = ?")
    .get(pat.id) as { n: number };
  assert.equal(audit.n, 1);
});

test('the same work email gives a Possible match note, never a second contact or a merge', async () => {
  const { demo } = await setup();
  const marcus = actorOf(demo, 'marcus');
  const imani = demo.db
    .prepare("SELECT id, version FROM contacts WHERE display_name = 'Imani Okoro'")
    .get() as { id: string; version: number };
  const before = demo.db.prepare('SELECT count(*) AS n FROM contacts').get() as { n: number };
  await people(demo, marcus, COBALT);
  const after = demo.db.prepare('SELECT count(*) AS n FROM contacts').get() as { n: number };
  assert.equal(after.n - before.n, 3, 'Riley, Sam and Pat; not a second Imani');
  const notes = demo.db
    .prepare('SELECT * FROM contact_possible_matches WHERE contact_id = ?')
    .all(imani.id) as Record<string, string>[];
  assert.equal(notes.length, 1);
  assert.equal(notes[0]?.reason, 'email');
  assert.equal(notes[0]?.found_name, 'Imani Okoro');
  assert.equal(notes[0]?.lookup_id, (peopleRow(demo) as { id: string }).id);
  const row = demo.db.prepare('SELECT version, found_by FROM contacts WHERE id = ?').get(imani.id);
  assert.deepEqual(
    { ...row },
    { version: imani.version, found_by: null },
    'the contact is untouched',
  );
  const message = String(peopleRow(demo).message);
  assert.match(message, /1 already in the CRM \(a Possible match was noted, nothing merged\)/);
});

test('two contacts with the same name are allowed: a name alone never blocks or merges', async () => {
  const { demo } = await setup();
  const marcus = actorOf(demo, 'marcus');
  runCommand(demo.db, marcus, {
    command: 'contact.create',
    idempotencyKey: randomUUID(),
    input: { firstName: 'Pat', lastName: 'Placeholder', email: 'pat@elsewhere.test' },
  });
  await people(demo, marcus, BRINDLE);
  const rows = demo.db
    .prepare(
      "SELECT found_by FROM contacts WHERE display_name = 'Pat Placeholder' ORDER BY found_by",
    )
    .all() as { found_by: string | null }[];
  assert.deepEqual(
    rows.map((row) => row.found_by),
    [null, 'apollo'],
  );
  assert.equal(
    (demo.db.prepare('SELECT count(*) AS n FROM contact_possible_matches').get() as { n: number })
      .n,
    0,
  );
});

test('a person an earlier lookup made at this company is not matched, charged or noted again', async () => {
  const { demo, apollo } = await setup();
  const marcus = actorOf(demo, 'marcus');
  await people(demo, marcus, BRINDLE);
  const seenBefore = apollo.seen.length;
  const [second] = await people(demo, marcus, BRINDLE);
  assert.equal(second?.outcome, 'ok');
  const later = apollo.seen.slice(seenBefore).map((request) => request.url.pathname);
  assert.deepEqual(later, ['/api/v1/mixed_people/api_search'], 'the free search only');
  assert.equal(found(demo, BRINDLE).length, 4, 'no duplicates');
  const notes = demo.db
    .prepare("SELECT count(*) AS n FROM contact_possible_matches WHERE reason = 'apollo_id'")
    .get() as { n: number };
  assert.equal(notes.n, 0, "Apollo's own contacts at the same company get no Possible match note");
  const used = demo.db
    .prepare("SELECT units FROM enrichment_usage WHERE provider = 'apollo'")
    .get();
  assert.deepEqual(
    { ...used },
    { units: 5 },
    '1 for the company and 4 matches, nothing the second time',
  );
});

test('a value that looks like an account number is dropped and counted; the rest is kept', async () => {
  const behavior: Behavior = (request, response) => {
    if (!request.url.pathname.endsWith('/people/match')) {
      return false;
    }
    const person = {
      first_name: 'Quinn',
      last_name: 'Sample',
      title: 'Owner, routing number 021000021',
      email: 'quinn@example.test',
      email_status: 'verified',
    };
    response.end(JSON.stringify({ person, match_confidence: 'high' }));
    return true;
  };
  const { demo } = await setup(behavior);
  await people(demo, actorOf(demo, 'marcus'), BRINDLE);
  const [contact] = found(demo, BRINDLE);
  assert.equal(contact?.title, null, 'the title was dropped');
  assert.match(
    String(peopleRow(demo).message),
    /values not kept because they looked like an account/,
  );
});
