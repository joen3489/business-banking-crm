import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ADMIN,
  ANALYST,
  BANKER,
  MANAGER,
  OTHER_BANKER,
  freshDatabase,
  run,
  statusOf,
} from './helpers.ts';

type Db = ReturnType<typeof freshDatabase>;

function company(db: Db, legalName = 'Acme Plumbing LLC') {
  return run(db, BANKER, 'company.create', { legalName });
}

function contact(db: Db, extra: Record<string, unknown> = {}) {
  return run(db, BANKER, 'contact.create', { firstName: 'Dana', lastName: 'Lee', ...extra });
}

function one(db: Db, sql: string, ...params: string[]) {
  return db.prepare(sql).get(...params) as Record<string, unknown>;
}

test('company create, update and versioning; analysts are refused', () => {
  const db = freshDatabase();
  assert.equal(
    statusOf(() => run(db, ANALYST, 'company.create', { legalName: 'X Co' })),
    403,
  );
  const created = company(db);
  const row = one(db, 'SELECT * FROM companies WHERE id = ?', created.id);
  assert.equal(row.name_normalized, 'acme plumbing llc');
  assert.equal(row.owner_id, BANKER.id);
  assert.equal(row.lifecycle, 'prospect');
  const updated = run(
    db,
    BANKER,
    'company.update',
    {
      id: created.id,
      legalName: 'Acme Plumbing, Inc.',
      entityType: 'c_corp',
      annualRevenueCents: 500000,
    },
    created.version,
  );
  assert.equal(updated.version, 2);
  assert.equal(
    statusOf(() =>
      run(db, BANKER, 'company.update', { id: created.id, legalName: 'Stale' }, created.version),
    ),
    409,
  );
  assert.equal(
    statusOf(() => run(db, ANALYST, 'company.update', { id: created.id, legalName: 'Z' }, 2)),
    403,
  );
  assert.equal(
    statusOf(() =>
      run(db, BANKER, 'company.update', { id: created.id, legalName: 'Z', lifecycle: 'member' }, 2),
    ),
    400,
  );
  assert.equal(
    statusOf(() =>
      run(db, BANKER, 'company.update', { id: created.id, legalName: 'Z', entityType: 'bogus' }, 2),
    ),
    400,
  );
});

test('duplicate company names are refused unless confirmed', () => {
  const db = freshDatabase();
  company(db);
  assert.equal(
    statusOf(() => company(db, 'ACME plumbing, LLC')),
    409,
  );
  const again = run(db, BANKER, 'company.create', {
    legalName: 'ACME plumbing, LLC',
    confirmDuplicate: true,
  });
  assert.ok(again.id);
  const archived = company(db, 'Old Co');
  run(db, BANKER, 'company.archive', { id: archived.id }, archived.version);
  assert.ok(company(db, 'Old Co').id);
});

test('owner rules: managers assign, a banker only takes an unowned record', () => {
  const db = freshDatabase();
  const created = run(db, MANAGER, 'company.create', { legalName: 'Unowned LLC' });
  assert.equal(one(db, 'SELECT owner_id FROM companies WHERE id = ?', created.id).owner_id, null);
  const input = { id: created.id, ownerId: OTHER_BANKER.id };
  assert.equal(
    statusOf(() => run(db, BANKER, 'company.setOwner', input, 1)),
    403,
  );
  assert.equal(
    statusOf(() => run(db, ANALYST, 'company.setOwner', input, 1)),
    403,
  );
  const taken = run(db, BANKER, 'company.setOwner', { id: created.id, ownerId: BANKER.id }, 1);
  assert.equal(
    statusOf(() =>
      run(
        db,
        OTHER_BANKER,
        'company.setOwner',
        { id: created.id, ownerId: OTHER_BANKER.id },
        taken.version,
      ),
    ),
    403,
  );
  run(db, MANAGER, 'company.setOwner', input, taken.version);
  assert.equal(
    one(db, 'SELECT owner_id FROM companies WHERE id = ?', created.id).owner_id,
    OTHER_BANKER.id,
  );
  assert.equal(
    statusOf(() => run(db, ADMIN, 'company.setOwner', { id: created.id, ownerId: 'nobody' }, 3)),
    400,
  );
});

test('archive and restore, for companies and contacts', () => {
  const db = freshDatabase();
  const created = company(db);
  assert.equal(
    statusOf(() => run(db, ANALYST, 'company.archive', { id: created.id }, 1)),
    403,
  );
  const archived = run(db, BANKER, 'company.archive', { id: created.id }, 1);
  assert.equal(
    statusOf(() => run(db, BANKER, 'company.archive', { id: created.id }, archived.version)),
    409,
  );
  run(db, BANKER, 'company.restore', { id: created.id }, archived.version);
  const person = contact(db);
  const gone = run(db, BANKER, 'contact.archive', { id: person.id }, 1);
  run(db, BANKER, 'contact.restore', { id: person.id }, gone.version);
  assert.equal(
    one(db, 'SELECT archived_at FROM contacts WHERE id = ?', person.id).archived_at,
    null,
  );
});

test('contact create with email, phone and company role; update; owner', () => {
  const db = freshDatabase();
  const acme = company(db);
  assert.equal(
    statusOf(() => run(db, ANALYST, 'contact.create', { firstName: 'A' })),
    403,
  );
  assert.equal(
    statusOf(() => run(db, BANKER, 'contact.create', {})),
    400,
  );
  assert.equal(
    statusOf(() => contact(db, { email: 'not-an-email' })),
    400,
  );
  const person = contact(db, {
    email: 'Dana@Example.com',
    phone: '(555) 123-4567',
    companyId: acme.id,
    role: 'cfo',
  });
  const methods = db
    .prepare(
      'SELECT kind, value_normalized, is_primary FROM contact_methods WHERE contact_id = ? ORDER BY kind',
    )
    .all(person.id);
  assert.deepEqual(
    methods.map((m) => [m.kind, m.value_normalized, m.is_primary]),
    [
      ['email', 'dana@example.com', 1],
      ['phone', '5551234567', 1],
    ],
  );
  assert.equal(
    one(db, 'SELECT role FROM company_contacts WHERE contact_id = ?', person.id).role,
    'cfo',
  );
  assert.equal(
    statusOf(() => contact(db, { companyId: 'missing' })),
    400,
  );
  run(
    db,
    BANKER,
    'contact.update',
    { id: person.id, firstName: 'Dana', lastName: 'Smith', title: 'CFO' },
    1,
  );
  assert.equal(
    one(db, 'SELECT display_name FROM contacts WHERE id = ?', person.id).display_name,
    'Dana Smith',
  );
  assert.equal(
    statusOf(() =>
      run(db, BANKER, 'contact.setOwner', { id: person.id, ownerId: OTHER_BANKER.id }, 2),
    ),
    403,
  );
  run(db, MANAGER, 'contact.setOwner', { id: person.id, ownerId: OTHER_BANKER.id }, 2);
});

test('duplicate contact email is refused unless confirmed', () => {
  const db = freshDatabase();
  contact(db, { email: 'dana@example.com' });
  assert.equal(
    statusOf(() => contact(db, { firstName: 'Other', email: ' DANA@example.com ' })),
    409,
  );
  const second = contact(db, {
    firstName: 'Other',
    email: 'dana@example.com',
    confirmDuplicate: true,
  });
  assert.ok(second.id);
});

test('contact methods: first is primary, one primary per kind, make primary, remove promotes', () => {
  const db = freshDatabase();
  const person = contact(db);
  const add = (value: string, kind = 'email') =>
    run(db, BANKER, 'contactMethod.add', { contactId: person.id, kind, value });
  const first = add('a@example.com');
  const second = add('b@example.com');
  const phone = add('555-222-3333', 'phone');
  const primaryOf = (kind: string) =>
    one(
      db,
      'SELECT id FROM contact_methods WHERE contact_id = ? AND kind = ? AND is_primary = 1',
      person.id,
      kind,
    ).id;
  assert.equal(primaryOf('email'), first.id);
  assert.equal(primaryOf('phone'), phone.id);
  run(db, BANKER, 'contactMethod.makePrimary', { id: second.id }, second.version);
  assert.equal(primaryOf('email'), second.id);
  run(
    db,
    BANKER,
    'contactMethod.update',
    { id: first.id, value: 'z@example.com', label: 'work' },
    2,
  );
  assert.equal(
    one(db, 'SELECT value_normalized FROM contact_methods WHERE id = ?', first.id).value_normalized,
    'z@example.com',
  );
  assert.equal(
    statusOf(() => run(db, BANKER, 'contactMethod.update', { id: first.id, value: 'bad' }, 3)),
    400,
  );
  assert.equal(
    statusOf(() => run(db, ANALYST, 'contactMethod.remove', { id: second.id }, 2)),
    403,
  );
  run(db, BANKER, 'contactMethod.remove', { id: second.id }, 2);
  assert.equal(primaryOf('email'), first.id);
});

test('company contacts: add, update, end, and refusals', () => {
  const db = freshDatabase();
  const acme = company(db);
  const person = contact(db);
  const link = (extra: Record<string, unknown> = {}) =>
    run(db, BANKER, 'companyContact.add', {
      companyId: acme.id,
      contactId: person.id,
      role: 'owner',
      ownershipBps: 5000,
      startedOn: '2020-01-01',
      ...extra,
    });
  const added = link();
  assert.ok(link({ role: 'officer' }).id);
  const updated = run(
    db,
    BANKER,
    'companyContact.update',
    { id: added.id, role: 'owner', ownershipBps: 7500, startedOn: '2020-01-01' },
    1,
  );
  assert.equal(
    statusOf(() => run(db, ANALYST, 'companyContact.end', { id: added.id }, 2)),
    403,
  );
  assert.equal(
    statusOf(() =>
      run(
        db,
        BANKER,
        'companyContact.end',
        { id: added.id, endedOn: '2019-01-01' },
        updated.version,
      ),
    ),
    400,
  );
  const ended = run(
    db,
    BANKER,
    'companyContact.end',
    { id: added.id, endedOn: '2024-06-30' },
    updated.version,
  );
  assert.equal(
    statusOf(() => run(db, BANKER, 'companyContact.end', { id: added.id }, ended.version)),
    409,
  );
  assert.ok(link().id);
});

test('contact method refusals: duplicate, invalid values, analysts', () => {
  const db = freshDatabase();
  const person = contact(db);
  const add = (value: string, kind = 'email') =>
    run(db, BANKER, 'contactMethod.add', { contactId: person.id, kind, value });
  add('a@example.com');
  assert.equal(
    statusOf(() => add('A@example.com')),
    409,
  );
  assert.equal(
    statusOf(() => add('nope')),
    400,
  );
  assert.equal(
    statusOf(() => add('12', 'phone')),
    400,
  );
  assert.equal(
    statusOf(() =>
      run(db, ANALYST, 'contactMethod.add', {
        contactId: person.id,
        kind: 'email',
        value: 'c@example.com',
      }),
    ),
    403,
  );
});

test('company contact refusals: duplicate role, bad values, analysts', () => {
  const db = freshDatabase();
  const acme = company(db);
  const person = contact(db);
  const link = (extra: Record<string, unknown> = {}) =>
    run(db, BANKER, 'companyContact.add', {
      companyId: acme.id,
      contactId: person.id,
      role: 'owner',
      startedOn: '2020-01-01',
      ...extra,
    });
  link();
  assert.equal(
    statusOf(() => link()),
    409,
  );
  assert.equal(
    statusOf(() => link({ role: 'ceo' })),
    400,
  );
  assert.equal(
    statusOf(() => link({ role: 'cfo', ownershipBps: 10001 })),
    400,
  );
  assert.equal(
    statusOf(() => link({ contactId: 'missing' })),
    404,
  );
  assert.equal(
    statusOf(() =>
      run(db, ANALYST, 'companyContact.add', {
        companyId: acme.id,
        contactId: person.id,
        role: 'cfo',
      }),
    ),
    403,
  );
});
