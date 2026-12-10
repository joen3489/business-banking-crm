import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { loadSight } from '../src/auth/sight.ts';
import { navCounts } from '../src/http/nav.ts';
import { groupByDue, listTasks, taskFilters } from '../src/http/pages/task-data.ts';
import type { TaskListRow } from '../src/http/pages/task-data.ts';
import { ADMIN, ANALYST, BANKER, MANAGER, OTHER_BANKER, freshDatabase, run } from './helpers.ts';
import { statusOf } from './helpers.ts';
import { addCompany, addContact } from './loan-fixtures.ts';

const TODAY = '2026-12-09';

function taskRow(db: DatabaseSync, id: string): Record<string, string | number | null> {
  return db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as Record<string, never>;
}

function create(db: DatabaseSync, actor = BANKER, input: Record<string, unknown> = {}) {
  return run(db, actor, 'task.create', { title: 'Call Pat', type: 'call', ...input });
}

function dealFor(db: DatabaseSync, companyId: string): string {
  const pipeline = db.prepare('SELECT id FROM pipelines WHERE key = ?').get('commercial') as {
    id: string;
  };
  return run(db, BANKER, 'deal.create', {
    companyId,
    pipelineId: pipeline.id,
    product: 'term_loan',
  }).id;
}

test('task.create defaults the owner, type and priority; every role may create', () => {
  const db = freshDatabase();
  for (const actor of [ADMIN, MANAGER, BANKER, ANALYST]) {
    const made = create(db, actor, { title: `By ${actor.role}` });
    const row = taskRow(db, made.id);
    assert.equal(row.owner_id, actor.id);
    assert.equal(row.created_by, actor.id);
    assert.equal(row.priority, 'normal');
    assert.equal(row.status, 'open');
  }
  const other = run(db, BANKER, 'task.create', { title: 'Bare' });
  assert.equal(taskRow(db, other.id).type, 'other');
  assert.equal(
    statusOf(() => create(db, BANKER, { title: '' })),
    400,
  );
  assert.equal(
    statusOf(() => create(db, BANKER, { type: 'nonsense' })),
    400,
  );
  assert.equal(
    statusOf(() => create(db, BANKER, { dueOn: '2026-13-01' })),
    400,
  );
});

test('task.create links records, filling the deal company and the loan borrower', () => {
  const db = freshDatabase();
  const company = addCompany(db, 'Acme');
  const contact = addContact(db, 'Pat');
  const deal = dealFor(db, company);
  const viaDeal = create(db, BANKER, { dealId: deal, contactId: contact });
  assert.equal(taskRow(db, viaDeal.id).company_id, company);
  assert.equal(taskRow(db, viaDeal.id).contact_id, contact);
  const loan = run(db, BANKER, 'loan.create', {
    borrowerCompanyId: company,
    product: 'term_loan',
    originalAmountCents: 100_000,
    status: 'booked',
  });
  const viaLoan = create(db, BANKER, { loanId: loan.id });
  assert.equal(taskRow(db, viaLoan.id).company_id, company);
  assert.equal(
    statusOf(() => create(db, BANKER, { dealId: 'missing' })),
    404,
  );
  assert.equal(
    statusOf(() => create(db, BANKER, { ownerId: 'missing' })),
    404,
  );
  db.prepare("UPDATE users SET status = 'disabled' WHERE id = ?").run(OTHER_BANKER.id);
  assert.equal(
    statusOf(() => create(db, BANKER, { ownerId: OTHER_BANKER.id })),
    409,
  );
});

test('an analyst may create, update and complete their own task', () => {
  const db = freshDatabase();
  const made = create(db, ANALYST);
  const updated = run(
    db,
    ANALYST,
    'task.update',
    { id: made.id, title: 'Renamed', type: 'email', priority: 'high', dueOn: TODAY },
    1,
  );
  assert.equal(taskRow(db, made.id).title, 'Renamed');
  run(db, ANALYST, 'task.complete', { id: made.id }, updated.version);
  const row = taskRow(db, made.id);
  assert.equal(row.status, 'done');
  assert.ok(row.completed_at);
});

test('another banker cannot change or complete a task unless the owner, creator or a manager', () => {
  const db = freshDatabase();
  const made = create(db, BANKER);
  assert.equal(
    statusOf(() => run(db, OTHER_BANKER, 'task.complete', { id: made.id }, 1)),
    403,
  );
  assert.equal(
    statusOf(() =>
      run(
        db,
        OTHER_BANKER,
        'task.update',
        { id: made.id, title: 'x', type: 'call', priority: 'low' },
        1,
      ),
    ),
    403,
  );
  assert.equal(
    statusOf(() => run(db, OTHER_BANKER, 'task.cancel', { id: made.id }, 1)),
    403,
  );
  assert.equal(
    statusOf(() =>
      run(db, OTHER_BANKER, 'task.reassign', { id: made.id, ownerId: OTHER_BANKER.id }, 1),
    ),
    403,
  );
  assert.equal(taskRow(db, made.id).status, 'open');
  run(db, MANAGER, 'task.complete', { id: made.id }, 1);
  assert.equal(taskRow(db, made.id).status, 'done');
  // The creator may work a task that was handed to someone else.
  const handed = create(db, BANKER, { ownerId: OTHER_BANKER.id });
  run(db, BANKER, 'task.complete', { id: handed.id }, 1);
  assert.equal(taskRow(db, handed.id).status, 'done');
});

test('complete, cancel and reopen keep the completed_at invariant and are versioned', () => {
  const db = freshDatabase();
  const made = create(db);
  assert.equal(
    statusOf(() => run(db, BANKER, 'task.complete', { id: made.id }, 5)),
    409,
  );
  const done = run(db, BANKER, 'task.complete', { id: made.id }, 1);
  assert.equal(
    statusOf(() => run(db, BANKER, 'task.complete', { id: made.id }, done.version)),
    409,
  );
  assert.equal(
    statusOf(() => run(db, BANKER, 'task.cancel', { id: made.id }, done.version)),
    409,
  );
  const reopened = run(db, BANKER, 'task.reopen', { id: made.id }, done.version);
  assert.equal(taskRow(db, made.id).completed_at, null);
  assert.equal(
    statusOf(() => run(db, BANKER, 'task.reopen', { id: made.id }, reopened.version)),
    409,
  );
  const cancelled = run(db, BANKER, 'task.cancel', { id: made.id }, reopened.version);
  const row = taskRow(db, made.id);
  assert.equal(row.status, 'cancelled');
  assert.ok(row.completed_at);
  assert.equal(
    statusOf(() =>
      run(
        db,
        BANKER,
        'task.update',
        { id: made.id, title: 'x', type: 'call', priority: 'low' },
        cancelled.version,
      ),
    ),
    409,
  );
});

test('the owner may hand a task over, a manager may reassign any, nobody else', () => {
  const db = freshDatabase();
  const made = create(db, BANKER);
  const handed = run(db, BANKER, 'task.reassign', { id: made.id, ownerId: OTHER_BANKER.id }, 1);
  assert.equal(taskRow(db, made.id).owner_id, OTHER_BANKER.id);
  assert.equal(
    statusOf(() => run(db, BANKER, 'task.reassign', { id: made.id, ownerId: BANKER.id }, 2)),
    403,
  );
  run(db, MANAGER, 'task.reassign', { id: made.id, ownerId: BANKER.id }, handed.version);
  assert.equal(taskRow(db, made.id).owner_id, BANKER.id);
  assert.equal(
    statusOf(() => run(db, MANAGER, 'task.reassign', { id: made.id, ownerId: BANKER.id }, 3)),
    409,
  );
});

test('completing with log-as-activity writes a note on the same records', () => {
  const db = freshDatabase();
  const company = addCompany(db, 'Acme');
  const deal = dealFor(db, company);
  const made = create(db, BANKER, { dealId: deal, notes: 'Left a message', title: 'Call Pat' });
  run(db, BANKER, 'task.complete', { id: made.id, logActivity: true }, 1);
  const activity = db.prepare('SELECT * FROM activities').get() as Record<string, string>;
  assert.equal(activity.kind, 'note');
  assert.equal(activity.subject, 'Call Pat');
  assert.equal(activity.body, 'Left a message');
  const links = db
    .prepare('SELECT deal_id, company_id FROM activity_links WHERE activity_id = ?')
    .all(activity.id) as { deal_id: string | null; company_id: string | null }[];
  assert.ok(links.some((link) => link.deal_id === deal));
  assert.ok(links.some((link) => link.company_id === company));
  const audit = db.prepare("SELECT count(*) AS n FROM audit_log WHERE record_type = 'activity'");
  assert.equal((audit.get() as { n: number }).n, 1);
});

test('log-as-activity needs a loggable type, a link and a non-analyst', () => {
  const db = freshDatabase();
  const company = addCompany(db, 'Acme');
  const review = create(db, BANKER, { type: 'document_request', companyId: company });
  assert.equal(
    statusOf(() => run(db, BANKER, 'task.complete', { id: review.id, logActivity: true }, 1)),
    400,
  );
  const unlinked = create(db, BANKER);
  assert.equal(
    statusOf(() => run(db, BANKER, 'task.complete', { id: unlinked.id, logActivity: true }, 1)),
    400,
  );
  const linked = create(db, ANALYST, { companyId: company });
  assert.equal(
    statusOf(() => run(db, ANALYST, 'task.complete', { id: linked.id, logActivity: true }, 1)),
    403,
  );
  assert.equal(taskRow(db, linked.id).status, 'open');
  assert.equal((db.prepare('SELECT count(*) AS n FROM activities').get() as { n: number }).n, 0);
});

function fakeRow(due: string | null): TaskListRow {
  return { id: String(due), due_on: due } as TaskListRow;
}

test('tasks group into overdue, today, this week, later and no date', () => {
  const rows = [
    '2026-12-20',
    null,
    '2026-12-09',
    '2026-12-16',
    '2026-12-17',
    '2026-12-08',
    '2026-11-01',
  ].map(fakeRow);
  const groups = groupByDue(rows, TODAY).map((group) => [
    group.label,
    group.tasks.map((task) => task.due_on),
  ]);
  assert.deepEqual(groups, [
    ['Overdue', ['2026-12-08', '2026-11-01']],
    ['Today', ['2026-12-09']],
    ['This week', ['2026-12-16']],
    ['Later', ['2026-12-20', '2026-12-17']],
    ['No date', [null]],
  ]);
  assert.deepEqual(groupByDue([], TODAY), []);
});

test('list tabs: mine, team, created by me and done in the last 30 days', () => {
  const db = freshDatabase();
  const mine = create(db, BANKER, { title: 'Mine' });
  create(db, OTHER_BANKER, { title: 'Theirs' });
  create(db, BANKER, { title: 'Handed', ownerId: OTHER_BANKER.id });
  const old = create(db, BANKER, { title: 'Old done' });
  run(db, BANKER, 'task.complete', { id: old.id }, 1);
  db.prepare('UPDATE tasks SET completed_at = ? WHERE id = ?').run(
    '2026-10-01T00:00:00.000Z',
    old.id,
  );
  const recent = create(db, BANKER, { title: 'Recent done' });
  run(db, BANKER, 'task.complete', { id: recent.id }, 1);
  db.prepare('UPDATE tasks SET completed_at = ? WHERE id = ?').run(
    '2026-12-01T00:00:00.000Z',
    recent.id,
  );
  const titles = (query: string, actor = BANKER) =>
    listTasks(db, taskFilters(new URLSearchParams(query)), loadSight(db, actor), TODAY)
      .map((task) => task.title)
      .sort();
  assert.deepEqual(titles(''), ['Mine']);
  assert.deepEqual(titles('tab=team'), ['Handed', 'Mine', 'Theirs']);
  assert.deepEqual(titles('tab=created'), ['Handed', 'Mine']);
  assert.deepEqual(titles('tab=done'), ['Recent done']);
  assert.deepEqual(titles('tab=done', OTHER_BANKER), []);
  assert.deepEqual(titles('tab=team&type=call&owner=' + OTHER_BANKER.id), ['Handed', 'Theirs']);
  assert.deepEqual(titles('tab=team&priority=high'), []);
  assert.equal(mine.version, 1);
});

test('the nav badge counts only my overdue open tasks', () => {
  const db = freshDatabase();
  create(db, BANKER, { dueOn: '2026-12-01' });
  create(db, BANKER, { dueOn: '2026-12-08' });
  create(db, BANKER, { dueOn: TODAY });
  create(db, BANKER, { dueOn: '2026-12-20' });
  create(db, BANKER);
  create(db, OTHER_BANKER, { dueOn: '2026-11-01' });
  const done = create(db, BANKER, { dueOn: '2026-11-15' });
  run(db, BANKER, 'task.complete', { id: done.id }, 1);
  const cancelled = create(db, BANKER, { dueOn: '2026-11-15' });
  run(db, BANKER, 'task.cancel', { id: cancelled.id }, 1);
  assert.equal(navCounts(db, BANKER, TODAY).overdueTasks, 2);
  assert.equal(navCounts(db, OTHER_BANKER, TODAY).overdueTasks, 1);
  assert.equal(navCounts(db, MANAGER, TODAY).overdueTasks, 0);
});
