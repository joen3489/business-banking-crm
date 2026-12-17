import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ANALYST, BANKER, count, freshDatabase, run, statusOf } from './helpers.ts';

type Db = ReturnType<typeof freshDatabase>;
type Saved = { id: string; contactId: string; companyId: string | null; eventId: string | null };

const NEW_EVENT = { name: 'Chamber breakfast', heldOn: '2026-12-01' };
const BASE = {
  firstName: 'Wes',
  lastName: 'Hartigan',
  title: 'Operations Manager',
  emails: ['wes@brindle.example'],
  phones: [{ value: '937-555-0177', label: 'mobile' }],
  company: { legalName: 'Brindle Creek Bakery' },
  newEvent: NEW_EVENT,
  note: 'Fax: 937-555-0100',
  followUpOn: '2026-12-15',
};

function save(db: Db, input: Record<string, unknown>, actor = BANKER): Saved {
  return run(db, actor, 'card.save', input) as unknown as Saved;
}

function rows(db: Db, sql: string, ...params: string[]) {
  return db.prepare(sql).all(...params) as Record<string, string | number | null>[];
}

test('card.save creates the company, contact, event, meeting and follow-up in one go, each audited', () => {
  const db = freshDatabase();
  const saved = save(db, BASE);
  const contact = rows(db, 'SELECT * FROM contacts WHERE id = ?', saved.contactId)[0]!;
  assert.equal(contact.display_name, 'Wes Hartigan');
  assert.equal(contact.title, 'Operations Manager');
  const methods = rows(
    db,
    'SELECT kind, value, label, is_primary FROM contact_methods WHERE contact_id = ? ORDER BY kind',
    saved.contactId,
  );
  assert.deepEqual(
    methods.map((method) => [method.kind, method.value, method.label, method.is_primary]),
    [
      ['email', 'wes@brindle.example', null, 1],
      ['phone', '937-555-0177', 'mobile', 1],
    ],
  );
  const link = rows(
    db,
    'SELECT company_id FROM company_contacts WHERE contact_id = ?',
    saved.contactId,
  );
  assert.equal(link[0]?.company_id, saved.companyId);
  const meeting = rows(db, 'SELECT * FROM activities WHERE event_id = ?', saved.eventId!)[0]!;
  assert.equal(meeting.subject, 'Met at Chamber breakfast on Dec 1, 2026');
  assert.equal(meeting.kind, 'meeting');
  assert.equal(meeting.body, 'Fax: 937-555-0100');
  assert.equal(meeting.created_by, BANKER.id);
  const links = rows(
    db,
    'SELECT contact_id, company_id FROM activity_links WHERE activity_id = ?',
    String(meeting.id),
  );
  assert.ok(links.some((row) => row.contact_id === saved.contactId));
  assert.ok(links.some((row) => row.company_id === saved.companyId));
  const task = rows(db, 'SELECT * FROM tasks WHERE contact_id = ?', saved.contactId)[0]!;
  assert.equal(task.title, 'Follow up with Wes Hartigan');
  assert.equal(task.type, 'follow_up');
  assert.equal(task.due_on, '2026-12-15');
  assert.equal(task.owner_id, BANKER.id);
  const audited = rows(
    db,
    "SELECT DISTINCT record_type FROM audit_log WHERE command = 'card.save'",
  ).map((row) => row.record_type);
  for (const type of ['company', 'contact', 'event', 'activity', 'task', 'contact_method']) {
    assert.ok(audited.includes(type), type);
  }
});

test('a saved card with no follow-up asked for makes no task, and with no event makes a plain note', () => {
  const db = freshDatabase();
  const saved = save(db, { ...BASE, newEvent: null, followUpOn: null });
  assert.equal(count(db, 'tasks'), 0);
  assert.equal(saved.eventId, null);
  const note = rows(db, 'SELECT kind, subject FROM activities')[0]!;
  assert.deepEqual([note.kind, note.subject], ['note', 'Business card received']);
});

function existingContact(db: Db): string {
  return run(db, BANKER, 'contact.create', {
    firstName: 'Wes',
    lastName: 'Hartigan',
    title: 'Owner',
    email: 'wes@brindle.example',
    phone: '937-555-0177',
  }).id;
}

test('adding a card to an existing contact adds what is missing and never overwrites', () => {
  const db = freshDatabase();
  const contactId = existingContact(db);
  const saved = save(db, {
    ...BASE,
    contactId,
    emails: ['WES@brindle.example', 'wes.h@brindle.example'],
    phones: [{ value: '(937) 555-0177' }, { value: '937-555-0188', label: 'work' }],
  });
  assert.equal(saved.contactId, contactId);
  assert.equal(count(db, 'contacts'), 1);
  const methods = rows(
    db,
    'SELECT value FROM contact_methods WHERE contact_id = ? ORDER BY value',
    contactId,
  );
  assert.deepEqual(
    methods.map((method) => method.value),
    ['937-555-0177', '937-555-0188', 'wes.h@brindle.example', 'wes@brindle.example'],
  );
  assert.equal(rows(db, 'SELECT title FROM contacts WHERE id = ?', contactId)[0]?.title, 'Owner');
  const body = String(
    rows(db, 'SELECT body FROM activities WHERE event_id = ?', saved.eventId!)[0]?.body,
  );
  assert.match(body, /Title on the card: Operations Manager/);
  const linked = rows(db, 'SELECT 1 FROM company_contacts WHERE contact_id = ?', contactId);
  assert.equal(linked.length, 1, 'the contact is linked to the new company');
});

test('a title is filled in only when the contact has none', () => {
  const db = freshDatabase();
  const contactId = run(db, BANKER, 'contact.create', {
    firstName: 'Wes',
    lastName: 'Hartigan',
  }).id;
  save(db, { ...BASE, contactId });
  assert.equal(
    rows(db, 'SELECT title FROM contacts WHERE id = ?', contactId)[0]?.title,
    'Operations Manager',
  );
});

test('a card is never merged by itself: the same email is refused unless confirmed', () => {
  const db = freshDatabase();
  existingContact(db);
  assert.equal(
    statusOf(() => save(db, BASE)),
    409,
  );
  assert.equal(count(db, 'contacts'), 1);
  assert.equal(count(db, 'activities'), 0, 'the refused card left nothing behind');
  save(db, { ...BASE, confirmDuplicate: true });
  assert.equal(count(db, 'contacts'), 2);
});

test('a card with an account or routing number in its note is refused and writes nothing', () => {
  const db = freshDatabase();
  const input = { ...BASE, note: 'Routing 021000021' };
  assert.equal(
    statusOf(() => save(db, input)),
    400,
  );
  for (const table of ['contacts', 'companies', 'events', 'activities', 'tasks']) {
    assert.equal(count(db, table), 0, table);
  }
});

test('analysts cannot save a card, and an event or a name is required', () => {
  const db = freshDatabase();
  assert.equal(
    statusOf(() => save(db, BASE, ANALYST)),
    403,
  );
  assert.equal(
    statusOf(() => save(db, { ...BASE, firstName: null, lastName: null })),
    400,
  );
  assert.equal(
    statusOf(() => save(db, { ...BASE, eventId: 'x', newEvent: NEW_EVENT })),
    400,
  );
});
