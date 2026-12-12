import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanViewQuery, usableViewQuery, VIEW_WHITELISTS } from '../src/domain/saved-views.ts';
import { COMPANY_SORT } from '../src/http/pages/company-list.ts';
import { CONTACT_SORT } from '../src/http/pages/contact-list.ts';
import { DEAL_SORT } from '../src/http/pages/deal-list-table.ts';
import { LOAN_SORT } from '../src/http/pages/loan-list.ts';
import { TASK_SORT } from '../src/http/pages/tasks.ts';
import { ADMIN, BANKER, OTHER_BANKER, freshDatabase, run, statusOf } from './helpers.ts';
import { addMember, buildTeams } from './sight-harness.ts';
import { startClient } from './sight-client.ts';

const sortKeys = (columns: object) => Object.keys(columns).sort();

test('each list whitelist names exactly the sort keys its page sorts by', () => {
  assert.deepEqual([...VIEW_WHITELISTS.deals.sorts].sort(), sortKeys(DEAL_SORT));
  assert.deepEqual([...VIEW_WHITELISTS.companies.sorts].sort(), sortKeys(COMPANY_SORT));
  assert.deepEqual([...VIEW_WHITELISTS.contacts.sorts].sort(), sortKeys(CONTACT_SORT));
  assert.deepEqual([...VIEW_WHITELISTS.loans.sorts].sort(), sortKeys(LOAN_SORT));
  assert.deepEqual([...VIEW_WHITELISTS.tasks.sorts].sort(), sortKeys(TASK_SORT));
});

test('a view is refused for a filter or sort its list does not have, and stored in a fixed order', () => {
  assert.equal(cleanViewQuery('deals', '?status=open&owner=mine&q='), 'owner=mine&status=open');
  assert.equal(cleanViewQuery('deals', 'sort=amount&dir=desc'), 'dir=desc&sort=amount');
  for (const bad of [
    'sort=drop',
    'dir=sideways',
    'page=2',
    'remember=1',
    'moved=1',
    'lifecycle=member',
  ]) {
    assert.throws(() => cleanViewQuery('deals', bad), { status: 400 }, bad);
  }
  assert.throws(() => cleanViewQuery('loans', 'owner=mine'), { status: 400 });
  assert.throws(() => cleanViewQuery('tasks', `q=${'x'.repeat(101)}`), { status: 400 });
  assert.equal(
    cleanViewQuery('companies', 'cf_abc=1&lifecycle=member'),
    'cf_abc=1&lifecycle=member',
  );
});

test('using a stored view drops what the list no longer accepts instead of failing', () => {
  assert.equal(
    usableViewQuery('deals', 'owner=mine&sort=gone&page=3&status=open'),
    'owner=mine&status=open',
  );
});

test('savedView commands: create, rename, delete, with names unique per person and list', () => {
  const db = freshDatabase();
  const made = run(db, BANKER, 'savedView.create', {
    list: 'deals',
    name: 'Big ones',
    query: 'status=open&sort=amount&dir=desc',
  });
  assert.equal(
    statusOf(() =>
      run(db, BANKER, 'savedView.create', { list: 'deals', name: 'big ONES', query: '' }),
    ),
    409,
  );
  run(db, OTHER_BANKER, 'savedView.create', { list: 'deals', name: 'Big ones', query: '' });
  run(db, BANKER, 'savedView.create', { list: 'tasks', name: 'Big ones', query: '' });
  assert.equal(
    statusOf(() =>
      run(db, BANKER, 'savedView.create', { list: 'deals', name: 'Bad', query: 'sort=zzz' }),
    ),
    400,
  );
  run(db, BANKER, 'savedView.rename', { id: made.id, name: 'Largest first' }, made.version);
  const row = db
    .prepare('SELECT name, query, version FROM saved_views WHERE id = ?')
    .get(made.id) as {
    name: string;
    query: string;
    version: number;
  };
  assert.equal(row.name, 'Largest first');
  assert.equal(row.query, 'dir=desc&sort=amount&status=open');
  assert.equal(
    statusOf(() => run(db, BANKER, 'savedView.rename', { id: made.id, name: 'x' }, 1)),
    409,
  );
  run(db, BANKER, 'savedView.delete', { id: made.id }, row.version);
  assert.equal(
    statusOf(() => run(db, BANKER, 'savedView.delete', { id: made.id }, row.version + 1)),
    404,
  );
});

test("another banker cannot rename, share or delete a person's view; an admin can", () => {
  const db = freshDatabase();
  const made = run(db, BANKER, 'savedView.create', { list: 'loans', name: 'Mine', query: '' });
  for (const [command, input] of [
    ['savedView.rename', { id: made.id, name: 'Stolen' }],
    ['savedView.share', { id: made.id, sharedUnitId: null }],
    ['savedView.delete', { id: made.id }],
  ] as const) {
    assert.equal(
      statusOf(() => run(db, OTHER_BANKER, command, input, 1)),
      404,
      command,
    );
  }
  run(db, ADMIN, 'savedView.rename', { id: made.id, name: 'Renamed by admin' }, 1);
});

test('only an admin or a manager on the line shares a view with a team', () => {
  const { db, units, actors } = buildTeams();
  const view = (actor: typeof BANKER) =>
    run(db, actor, 'savedView.create', { list: 'deals', name: 'Mine', query: '' });
  const own = view(actors.northBanker);
  assert.equal(
    statusOf(() =>
      run(db, actors.northBanker, 'savedView.share', { id: own.id, sharedUnitId: units.north }, 1),
    ),
    403,
  );
  assert.equal(
    statusOf(() =>
      run(db, actors.northBanker, 'savedView.create', {
        list: 'deals',
        name: 'Shared',
        query: '',
        sharedUnitId: units.north,
      }),
    ),
    403,
  );
  const manager = actors.northManager;
  const shared = run(db, manager, 'savedView.create', {
    list: 'deals',
    name: 'North pipeline',
    query: 'owner=mine',
    sharedUnitId: units.north,
  });
  assert.ok(shared.id);
  assert.equal(
    statusOf(() =>
      run(db, manager, 'savedView.create', {
        list: 'deals',
        name: 'East pipeline',
        query: '',
        sharedUnitId: units.east,
      }),
    ),
    403,
  );
  run(db, ADMIN, 'savedView.create', {
    list: 'deals',
    name: 'East pipeline',
    query: '',
    sharedUnitId: units.east,
  });
});

test('list pages show defaults, own views and views shared with the viewer team, and nobody else', async () => {
  const { db, units, actors } = buildTeams();
  const nested = addMember(db, 'north-sub-banker', 'banker', units.north);
  run(db, actors.northManager, 'savedView.create', {
    list: 'deals',
    name: 'North weekly',
    query: 'owner=mine&status=open',
    sharedUnitId: units.north,
  });
  run(db, actors.northBanker, 'savedView.create', {
    list: 'deals',
    name: 'Quiet ones',
    query: 'quietDays=30',
  });
  const client = await startClient(db);
  try {
    const own = (await client.get(actors.northBanker, '/deals')).text;
    for (const label of [
      'Standard',
      'My open deals',
      'Closing this quarter',
      'Stuck',
      'North weekly',
      'Quiet ones',
    ]) {
      assert.match(own, new RegExp(`>${label}</a`), label);
    }
    assert.match(own, /href="\/deals\?quietDays=30"/);
    const teammate = (await client.get(nested, '/deals')).text;
    assert.match(teammate, />North weekly<\/a/);
    assert.doesNotMatch(teammate, /Quiet ones/);
    for (const outsider of [actors.southBanker, actors.eastBanker]) {
      assert.doesNotMatch((await client.get(outsider, '/deals')).text, /North weekly|Quiet ones/);
    }
    const companies = (await client.get(actors.northBanker, '/companies')).text;
    assert.match(companies, />My members<\/a/);
    assert.match(companies, />My prospects<\/a/);
    for (const path of ['/contacts', '/loans', '/tasks']) {
      assert.match(
        (await client.get(actors.northBanker, path)).text,
        /aria-label="Saved views"/,
        path,
      );
    }
  } finally {
    client.close();
  }
});

test('saving, renaming and deleting a view from the page ends with a plain notice', async () => {
  const { db, actors } = buildTeams();
  const client = await startClient(db);
  const banker = actors.northBanker;
  try {
    const saved = await client.post(banker, '/views', {
      list: 'deals',
      name: 'Big and open',
      query: 'status=open&sort=amount&dir=desc',
    });
    assert.equal(saved.status, 303);
    assert.match(
      saved.location ?? '',
      /^\/deals\?dir=desc&sort=amount&status=open&viewDone=saved&viewName=Big\+and\+open$/,
    );
    const page = (await client.get(banker, saved.location ?? '')).text;
    assert.match(page, /Big and open: Saved\. The view is a tab above the list\./);
    const open = (await client.get(banker, '/deals?dir=desc&sort=amount&status=open')).text;
    assert.match(open, /aria-current="true"\s*>Big and open</);
    assert.match(open, /Rename or delete this view/);
    const id = (db.prepare('SELECT id FROM saved_views').get() as { id: string }).id;
    const renamed = await client.post(banker, `/views/${id}/rename`, {
      name: 'Largest',
      expectedVersion: '1',
    });
    assert.match(renamed.location ?? '', /viewDone=renamed&viewName=Largest/);
    const gone = await client.post(banker, `/views/${id}/delete`, { expectedVersion: '2' });
    assert.equal(gone.location, '/deals?viewDone=deleted&viewName=Largest');
    assert.match(
      (await client.get(banker, gone.location ?? '')).text,
      /Largest: Deleted the view\./,
    );
    const refused = await client.post(banker, '/views', {
      list: 'deals',
      name: 'Bad',
      query: 'sort=zzz',
    });
    assert.equal(refused.status, 400);
  } finally {
    client.close();
  }
});

const rowOf = (id: string) => new RegExp(`href="/deals/${id}"`);

test('the shipped deal views filter by owner, stage age and expected close', async () => {
  const { db, actors, deals } = buildTeams();
  const banker = actors.northBanker;
  const month = new Date().toISOString().slice(0, 7);
  db.prepare('UPDATE deals SET expected_close_on = ? WHERE id = ?').run(`${month}-15`, deals.north);
  db.prepare("UPDATE deals SET expected_close_on = '2035-01-01' WHERE id = ?").run(deals.south);
  db.prepare("UPDATE deals SET stage_entered_at = '2026-01-01T00:00:00.000Z' WHERE id = ?").run(
    deals.north,
  );
  const client = await startClient(db);
  try {
    const month_ = (await client.get(banker, '/deals?close=month&status=open')).text;
    assert.match(month_, rowOf(deals.north));
    assert.doesNotMatch(month_, rowOf(deals.south));
    const mine = (await client.get(banker, '/deals?owner=mine&status=open')).text;
    assert.match(mine, rowOf(deals.north));
    assert.doesNotMatch(mine, rowOf(deals.south));
    const stuck = (await client.get(banker, '/deals?owner=mine&stageDays=30&status=open')).text;
    assert.match(stuck, rowOf(deals.north));
    assert.doesNotMatch(
      (await client.get(banker, '/deals?stageDays=99999&status=open')).text,
      rowOf(deals.north),
    );
  } finally {
    client.close();
  }
});
