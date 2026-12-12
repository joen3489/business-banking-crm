import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import { addCompany, pipelineId } from './deal-helpers.ts';
import { ADMIN, BANKER, MANAGER, freshDatabase, run, statusOf } from './helpers.ts';

type Db = DatabaseSync;

function company(db: Db, name: string, extra: Record<string, unknown> = {}) {
  return run(db, ADMIN, 'company.create', { legalName: name, confirmDuplicate: true, ...extra });
}

function contact(db: Db, email: string, extra: Record<string, unknown> = {}) {
  return run(db, ADMIN, 'contact.create', {
    firstName: 'Renata',
    lastName: 'Okafor',
    email,
    confirmDuplicate: true,
    ...extra,
  });
}

function one(db: Db, sql: string, ...params: string[]) {
  return db.prepare(sql).get(...params) as Record<string, unknown>;
}

function merge(db: Db, survivor: { id: string }, loser: { id: string }, take: string[] = []) {
  const version = (one(db, 'SELECT version FROM companies WHERE id = ?', survivor.id).version ??
    1) as number;
  return run(
    db,
    ADMIN,
    'company.merge',
    { survivorId: survivor.id, loserId: loser.id, takeFromLoser: take },
    version,
  ) as { id: string; version: number; mergeId: string };
}

function pair(db: Db) {
  const survivor = company(db, 'Harborview Marine Supply, LLC', { city: 'Cleveland' });
  const loser = company(db, 'Harborview Marine Supply LLC', {
    city: 'Parma',
    phone: '216-555-0142',
  });
  return { survivor, loser };
}

function workOn(db: Db, loserId: string) {
  const deal = run(db, BANKER, 'deal.create', {
    companyId: loserId,
    pipelineId: pipelineId(db),
    product: 'term_loan',
    requestedAmountCents: 10_000_000,
  });
  run(db, BANKER, 'task.create', { title: 'Call back', companyId: loserId });
  run(db, BANKER, 'activity.log', { kind: 'note', subject: 'Met', companyId: loserId });
  run(db, ADMIN, 'membership.open', {
    companyId: loserId,
    memberNumber: '5001',
    openedOn: '2026-01-05',
  });
  return deal;
}

test('company.merge moves links, takes chosen fields, archives the loser and audits both', () => {
  const db = freshDatabase();
  const { survivor, loser } = pair(db);
  const deal = workOn(db, loser.id);
  const person = contact(db, 'renata@harborview.example', { companyId: loser.id, role: 'owner' });
  const result = merge(db, survivor, loser, ['phone']);
  assert.equal(result.id, survivor.id);
  assert.equal(
    one(db, 'SELECT company_id FROM deals WHERE id = ?', deal.id).company_id,
    survivor.id,
  );
  assert.equal(
    one(db, 'SELECT company_id FROM company_contacts WHERE contact_id = ?', person.id).company_id,
    survivor.id,
  );
  assert.equal(one(db, 'SELECT count(*) AS n FROM tasks WHERE company_id = ?', survivor.id).n, 1);
  assert.equal(
    one(db, 'SELECT count(*) AS n FROM activity_links WHERE company_id = ?', survivor.id).n,
    1,
  );
  const kept = one(db, 'SELECT * FROM companies WHERE id = ?', survivor.id);
  assert.equal(kept.phone, '216-555-0142');
  assert.equal(kept.city, 'Cleveland');
  assert.equal(kept.lifecycle, 'member');
  const gone = one(db, 'SELECT * FROM companies WHERE id = ?', loser.id);
  assert.equal(gone.merged_into_id, survivor.id);
  assert.notEqual(gone.archived_at, null);
  const audit = db
    .prepare("SELECT record_id FROM audit_log WHERE command = 'company.merge' ORDER BY id")
    .all() as { record_id: string }[];
  assert.deepEqual(new Set(audit.map((row) => row.record_id)), new Set([survivor.id, loser.id]));
  assert.equal(
    statusOf(() => merge(db, survivor, loser)),
    409,
  );
  assert.equal(
    statusOf(() =>
      run(db, BANKER, 'company.merge', { survivorId: survivor.id, loserId: loser.id }),
    ),
    403,
  );
});

test('a duplicate on the survivor stays with the loser instead of failing the merge', () => {
  const db = freshDatabase();
  const { survivor, loser } = pair(db);
  const person = contact(db, 'a@harborview.example');
  for (const side of [survivor, loser]) {
    run(db, ADMIN, 'companyContact.add', {
      companyId: side.id,
      contactId: person.id,
      role: 'owner',
    });
  }
  merge(db, survivor, loser);
  const links = db
    .prepare('SELECT company_id FROM company_contacts WHERE contact_id = ?')
    .all(person.id) as { company_id: string }[];
  assert.deepEqual(links.map((row) => row.company_id).sort(), [survivor.id, loser.id].sort());
});

test('undo restores the loser, the fields and the moved rows, and is refused once the survivor changed', () => {
  const db = freshDatabase();
  const { survivor, loser } = pair(db);
  const deal = workOn(db, loser.id);
  const first = merge(db, survivor, loser, ['phone', 'city']);
  run(db, ADMIN, 'company.undoMerge', { id: first.mergeId });
  assert.equal(one(db, 'SELECT company_id FROM deals WHERE id = ?', deal.id).company_id, loser.id);
  const back = one(db, 'SELECT * FROM companies WHERE id = ?', survivor.id);
  assert.equal(back.city, 'Cleveland');
  assert.equal(back.phone, null);
  assert.equal(back.lifecycle, 'prospect');
  const restored = one(db, 'SELECT * FROM companies WHERE id = ?', loser.id);
  assert.equal(restored.archived_at, null);
  assert.equal(restored.merged_into_id, null);
  assert.equal(restored.lifecycle, 'member');
  assert.equal(
    statusOf(() => run(db, ADMIN, 'company.undoMerge', { id: first.mergeId })),
    409,
  );
  const second = merge(db, survivor, loser);
  run(db, BANKER, 'task.create', { title: 'New work', companyId: survivor.id });
  assert.equal(
    statusOf(() => run(db, ADMIN, 'company.undoMerge', { id: second.mergeId })),
    409,
  );
});

test('undo is refused after seven days', () => {
  const db = freshDatabase();
  const { survivor, loser } = pair(db);
  const done = merge(db, survivor, loser);
  db.prepare('UPDATE merges SET merged_at = ? WHERE id = ?').run(
    '2020-01-01T00:00:00.000Z',
    done.mergeId,
  );
  assert.equal(
    statusOf(() => run(db, ADMIN, 'company.undoMerge', { id: done.mergeId })),
    409,
  );
});

test('contact.merge unions emails and phones and moves deal roles, Apollo ids and sources', () => {
  const db = freshDatabase();
  const survivor = contact(db, 'renata@harborview.example', { phone: '216-555-0100' });
  const loser = contact(db, 'renata@harborview.example', { phone: '216-555-0199' });
  run(db, ADMIN, 'contactMethod.add', {
    contactId: loser.id,
    kind: 'email',
    value: 'r.okafor@harborview.example',
  });
  db.prepare("UPDATE contacts SET apollo_person_id = 'apollo-1' WHERE id = ?").run(loser.id);
  const deal = run(db, BANKER, 'deal.create', {
    companyId: addCompany(db),
    pipelineId: pipelineId(db),
    product: 'term_loan',
    requestedAmountCents: 1_000_000,
  });
  run(db, BANKER, 'dealContact.add', { dealId: deal.id, contactId: loser.id, role: 'guarantor' });
  const version = one(db, 'SELECT version FROM contacts WHERE id = ?', survivor.id)
    .version as number;
  const done = run(
    db,
    ADMIN,
    'contact.merge',
    { survivorId: survivor.id, loserId: loser.id },
    version,
  ) as unknown as { mergeId: string };
  const methods = db
    .prepare(
      'SELECT value_normalized, is_primary FROM contact_methods WHERE contact_id = ? ORDER BY value_normalized',
    )
    .all(survivor.id) as { value_normalized: string; is_primary: number }[];
  assert.equal(methods.filter((row) => row.is_primary === 1).length, 2);
  assert.equal(methods.length, 4);
  assert.equal(new Set(methods.map((row) => row.value_normalized)).size, 4);
  assert.equal(
    one(db, 'SELECT count(*) AS n FROM deal_contacts WHERE contact_id = ?', survivor.id).n,
    1,
  );
  assert.equal(
    one(db, 'SELECT apollo_person_id AS a FROM contacts WHERE id = ?', survivor.id).a,
    'apollo-1',
  );
  run(db, ADMIN, 'contact.undoMerge', { id: done.mergeId });
  assert.equal(
    one(db, 'SELECT count(*) AS n FROM contact_methods WHERE contact_id = ?', loser.id).n,
    3,
  );
  assert.equal(
    one(
      db,
      'SELECT count(*) AS n FROM contact_methods WHERE contact_id = ? AND is_primary = 1',
      loser.id,
    ).n,
    2,
  );
  assert.equal(
    one(db, 'SELECT apollo_person_id AS a FROM contacts WHERE id = ?', survivor.id).a,
    null,
  );
});

test('merging needs an admin or manager, two different active records', () => {
  const db = freshDatabase();
  const { survivor, loser } = pair(db);
  assert.equal(
    statusOf(() => merge(db, survivor, survivor)),
    400,
  );
  run(db, ADMIN, 'company.archive', { id: loser.id }, 1);
  assert.equal(
    statusOf(() => merge(db, survivor, loser)),
    409,
  );
  assert.equal(
    statusOf(() =>
      run(db, MANAGER, 'company.merge', { survivorId: loser.id, loserId: survivor.id }, 1),
    ),
    409,
  );
});
