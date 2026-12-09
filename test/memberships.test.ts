import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ADMIN, ANALYST, BANKER, MANAGER, freshDatabase, run, statusOf } from './helpers.ts';

type Db = ReturnType<typeof freshDatabase>;

function setup() {
  const db = freshDatabase();
  const company = run(db, BANKER, 'company.create', { legalName: 'Acme LLC' });
  const person = run(db, BANKER, 'contact.create', { firstName: 'Pat', lastName: 'Lee' });
  return { db, company: company.id, person: person.id };
}

const lifecycleOf = (db: Db, table: string, id: string) =>
  (db.prepare(`SELECT lifecycle FROM ${table} WHERE id = ?`).get(id) as { lifecycle: string })
    .lifecycle;

const membership = (db: Db, id: string) =>
  db.prepare('SELECT * FROM memberships WHERE id = ?').get(id) as Record<string, unknown>;

test('membership.open makes a company a member and keeps leading zeros', () => {
  const { db, company } = setup();
  const opened = run(db, BANKER, 'membership.open', {
    companyId: company,
    memberNumber: '  00123 ',
    openedOn: '2026-01-05',
  });
  assert.equal(membership(db, opened.id).member_number, '00123');
  assert.equal(lifecycleOf(db, 'companies', company), 'member');
  const audit = db
    .prepare("SELECT count(*) AS n FROM audit_log WHERE record_type = 'company' AND command = ?")
    .get('membership.open') as { n: number };
  assert.equal(audit.n, 1);
});

test('membership.open takes the company branch and works for a person', () => {
  const { db, company, person } = setup();
  const branch = run(db, ADMIN, 'branch.create', { name: 'Main' });
  const current = db.prepare('SELECT version FROM companies WHERE id = ?').get(company) as {
    version: number;
  };
  run(
    db,
    BANKER,
    'company.update',
    { id: company, legalName: 'Acme LLC', branchId: branch.id },
    current.version,
  );
  const opened = run(db, BANKER, 'membership.open', {
    companyId: company,
    memberNumber: '1',
    openedOn: '2026-01-05',
  });
  assert.equal(membership(db, opened.id).branch_id, branch.id);
  run(db, BANKER, 'membership.open', {
    contactId: person,
    memberNumber: '2',
    openedOn: '2026-01-06',
  });
  assert.equal(lifecycleOf(db, 'contacts', person), 'member');
});

test('membership.open refusals: role, holder choice, duplicates, number taken', () => {
  const { db, company, person } = setup();
  const input = { companyId: company, memberNumber: '7', openedOn: '2026-01-05' };
  assert.equal(
    statusOf(() => run(db, ANALYST, 'membership.open', input)),
    403,
  );
  assert.equal(
    statusOf(() => run(db, BANKER, 'membership.open', { ...input, companyId: null })),
    400,
  );
  assert.equal(
    statusOf(() => run(db, BANKER, 'membership.open', { ...input, contactId: person })),
    400,
  );
  assert.equal(
    statusOf(() => run(db, BANKER, 'membership.open', { ...input, companyId: 'x' })),
    404,
  );
  run(db, BANKER, 'membership.open', input);
  assert.equal(
    statusOf(() => run(db, BANKER, 'membership.open', { ...input, memberNumber: '8' })),
    409,
  );
  const taken = { contactId: person, memberNumber: '7', openedOn: '2026-01-05' };
  assert.equal(
    statusOf(() => run(db, BANKER, 'membership.open', taken)),
    409,
  );
  const zeros = { ...taken, memberNumber: '07' };
  assert.equal(
    statusOf(() => run(db, BANKER, 'membership.open', zeros)),
    0,
  );
});

test('membership.close is versioned, checks dates and sets former_member', () => {
  const { db, company } = setup();
  const opened = run(db, BANKER, 'membership.open', {
    companyId: company,
    memberNumber: '9',
    openedOn: '2026-03-01',
  });
  assert.equal(
    statusOf(() =>
      run(db, ANALYST, 'membership.close', { id: opened.id, closedOn: '2026-04-01' }, 1),
    ),
    403,
  );
  assert.equal(
    statusOf(() =>
      run(db, BANKER, 'membership.close', { id: opened.id, closedOn: '2026-02-01' }, 1),
    ),
    400,
  );
  assert.equal(
    statusOf(() =>
      run(db, BANKER, 'membership.close', { id: opened.id, closedOn: '2026-04-01' }, 5),
    ),
    409,
  );
  const closed = run(db, BANKER, 'membership.close', { id: opened.id, closedOn: '2026-04-01' }, 1);
  assert.equal(closed.version, 2);
  assert.equal(lifecycleOf(db, 'companies', company), 'former_member');
  assert.equal(
    statusOf(() =>
      run(db, BANKER, 'membership.close', { id: opened.id, closedOn: '2026-04-02' }, 2),
    ),
    409,
  );
});

test('membership.reopen and correct are for managers and keep the rules', () => {
  const { db, company } = setup();
  const first = run(db, BANKER, 'membership.open', {
    companyId: company,
    memberNumber: '1',
    openedOn: '2026-01-01',
  });
  run(db, BANKER, 'membership.close', { id: first.id, closedOn: '2026-02-01' }, 1);
  const second = run(db, BANKER, 'membership.open', {
    companyId: company,
    memberNumber: '2',
    openedOn: '2026-03-01',
  });
  assert.equal(
    statusOf(() => run(db, BANKER, 'membership.reopen', { id: first.id }, 2)),
    403,
  );
  assert.equal(
    statusOf(() => run(db, MANAGER, 'membership.reopen', { id: first.id }, 2)),
    409,
  );
  run(db, BANKER, 'membership.close', { id: second.id, closedOn: '2026-03-02' }, 1);
  assert.equal(
    statusOf(() => run(db, MANAGER, 'membership.reopen', { id: first.id }, 1)),
    409,
  );
  run(db, MANAGER, 'membership.reopen', { id: first.id }, 2);
  assert.equal(membership(db, first.id).closed_on, null);
  assert.equal(lifecycleOf(db, 'companies', company), 'member');
  const fix = { id: first.id, memberNumber: '2', openedOn: '2025-12-01' };
  assert.equal(
    statusOf(() => run(db, BANKER, 'membership.correct', fix, 3)),
    403,
  );
  assert.equal(
    statusOf(() => run(db, MANAGER, 'membership.correct', fix, 3)),
    409,
  );
  assert.equal(
    statusOf(() => run(db, MANAGER, 'membership.correct', { ...fix, memberNumber: '001' }, 1)),
    409,
  );
  const fixed = run(db, MANAGER, 'membership.correct', { ...fix, memberNumber: '001' }, 3);
  assert.equal(fixed.version, 4);
  assert.equal(membership(db, first.id).member_number, '001');
});

type Held = { id: string; version: number; closed_on: string | null };

function heldBy(db: Db, key: string, holder: string): Held[] {
  const column = key === 'companyId' ? 'company_id' : 'contact_id';
  return db
    .prepare(`SELECT id, version, closed_on FROM memberships WHERE ${column} = ?`)
    .all(holder) as Held[];
}

function expectedLifecycle(rows: Held[]): string {
  if (rows.some((row) => row.closed_on === null)) {
    return 'member';
  }
  return rows.length ? 'former_member' : 'prospect';
}

function randomStep(db: Db, key: string, holder: string, action: number, pick?: Held): void {
  if (action === 0 || !pick) {
    const number = `N${Math.random().toString(36).slice(2)}`;
    run(db, BANKER, 'membership.open', {
      [key]: holder,
      memberNumber: number,
      openedOn: '2026-01-01',
    });
  } else if (action === 1) {
    run(db, BANKER, 'membership.close', { id: pick.id, closedOn: '2026-06-01' }, pick.version);
  } else {
    run(db, MANAGER, 'membership.reopen', { id: pick.id }, pick.version);
  }
}

test('lifecycle always equals the derivation for random open, close and reopen sequences', () => {
  const { db, company, person } = setup();
  for (const [table, key, holder] of [
    ['companies', 'companyId', company],
    ['contacts', 'contactId', person],
  ] as const) {
    for (let step = 0; step < 60; step += 1) {
      const rows = heldBy(db, key, holder);
      const pick = rows[Math.floor(Math.random() * rows.length)];
      try {
        randomStep(db, key, holder, Math.floor(Math.random() * 3), pick);
      } catch {
        // refused steps are part of the sequence
      }
      assert.equal(lifecycleOf(db, table, holder), expectedLifecycle(heldBy(db, key, holder)));
    }
  }
});
