import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../src/auth/actor.ts';
import { createSession, findSession } from '../src/auth/sessions.ts';
import { HANDOVER_TYPES } from '../src/commands/handover-items.ts';
import { createApp } from '../src/http/app.ts';
import { ADMIN, run, statusOf } from './helpers.ts';
import { buildWorld } from './sight-world.ts';
import type { World } from './sight-world.ts';

const ALL = [...HANDOVER_TYPES];

function ownerOf(db: DatabaseSync, table: string, column: string, id: string): unknown {
  return (
    db.prepare(`SELECT ${column} AS who FROM ${table} WHERE id = ?`).get(id) as { who: unknown }
  ).who;
}

function handover(world: World, actor: Actor, fromId: string, toId: string, extra = {}) {
  return run(world.db, actor, 'user.handover', { fromId, toId, include: ALL, ...extra });
}

test('a handover moves every kind of work to the receiver and audits each change', () => {
  const world = buildWorld();
  const { db, actors, work } = world;
  const north = work.north;
  run(db, actors.northBanker, 'task.create', { title: 'Loose', dueOn: '2030-01-01' });
  db.prepare('UPDATE companies SET owner_id = ? WHERE id = ?').run(
    actors.northBanker.id,
    world.companyId,
  );
  const before = db.prepare('SELECT count(*) AS n FROM audit_log').get() as { n: number };
  handover(world, ADMIN, actors.northBanker.id, actors.southBanker.id);
  const south = actors.southBanker.id;
  assert.equal(ownerOf(db, 'deals', 'owner_id', north.deal), south);
  assert.equal(ownerOf(db, 'tasks', 'owner_id', north.task), south);
  assert.equal(ownerOf(db, 'loans', 'officer_id', north.loan), south);
  assert.equal(ownerOf(db, 'prospect_lists', 'owner_user_id', north.list), south);
  assert.equal(ownerOf(db, 'companies', 'owner_id', world.companyId), south);
  assert.equal(ownerOf(db, 'sequence_enrollments', 'enrolled_by', north.enrollment), south);
  const after = db.prepare('SELECT count(*) AS n FROM audit_log').get() as { n: number };
  assert.ok(after.n - before.n >= 6);
  const rest = db
    .prepare("SELECT count(*) AS n FROM tasks WHERE owner_id = ? AND status = 'open'")
    .get(actors.northBanker.id) as { n: number };
  assert.equal(rest.n, 0);
});

test('a handover can deactivate the leaving user, for admins only', () => {
  const world = buildWorld();
  const { actors } = world;
  const input = { include: ['deals'], deactivate: true };
  assert.equal(
    statusOf(() =>
      run(world.db, actors.northManager, 'user.handover', {
        fromId: actors.northBanker.id,
        toId: actors.southBanker.id,
        ...input,
      }),
    ),
    403,
  );
  run(world.db, ADMIN, 'user.handover', {
    fromId: actors.northBanker.id,
    toId: actors.southBanker.id,
    ...input,
  });
  assert.equal(ownerOf(world.db, 'users', 'status', actors.northBanker.id), 'disabled');
});

test('a handover cannot reach people outside the actor’s sight or line', () => {
  const world = buildWorld();
  const { actors } = world;
  const manager = actors.northManager;
  assert.equal(
    statusOf(() => handover(world, manager, actors.eastBanker.id, manager.id)),
    404,
  );
  assert.equal(
    statusOf(() => handover(world, manager, actors.northBanker.id, actors.eastBanker.id)),
    404,
  );
  assert.equal(
    statusOf(() => handover(world, manager, actors.southBanker.id, actors.northBanker.id)),
    403,
  );
  assert.equal(
    statusOf(() => handover(world, actors.northBanker, actors.southBanker.id, manager.id)),
    403,
  );
  assert.equal(
    statusOf(() => handover(world, manager, manager.id, manager.id)),
    400,
  );
});

test('reassigning a deal moves its open tasks and leaves finished ones', () => {
  const world = buildWorld();
  const { db, actors, work } = world;
  const done = run(db, actors.northBanker, 'task.create', {
    title: 'Done one',
    dealId: work.north.deal,
  });
  run(db, actors.northBanker, 'task.complete', { id: done.id }, 1);
  run(
    db,
    actors.northManager,
    'deal.setOwner',
    { id: work.north.deal, ownerId: actors.southBanker.id },
    1,
  );
  assert.equal(ownerOf(db, 'tasks', 'owner_id', work.north.task), actors.southBanker.id);
  assert.equal(ownerOf(db, 'tasks', 'owner_id', done.id), actors.northBanker.id);
});

test('reassigning a deal out of sight needs a confirmation', () => {
  const world = buildWorld();
  const { db, actors, work } = world;
  const input = { id: work.north.deal, ownerId: actors.eastBanker.id };
  const attempt = () => run(db, actors.northManager, 'deal.setOwner', input, 1);
  assert.equal(statusOf(attempt), 409);
  assert.equal(ownerOf(db, 'deals', 'owner_id', work.north.deal), actors.northBanker.id);
  run(db, actors.northManager, 'deal.setOwner', { ...input, confirmLeavesSight: true }, 1);
  assert.equal(ownerOf(db, 'deals', 'owner_id', work.north.deal), actors.eastBanker.id);
});

type Client = {
  get: (path: string) => Promise<Response>;
  post: (p: string, f: object) => Promise<Response>;
};

async function withClient<T>(world: World, actor: Actor, action: (client: Client) => Promise<T>) {
  const token = createSession(world.db, actor.id);
  const csrf = findSession(world.db, token)?.csrfToken ?? '';
  const server = createApp(world.db, 'entra', {
    entra: { tenantId: 'a', clientId: 'b', clientSecret: 'c', publicOrigin: 'http://x.test' },
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const headers = { cookie: `crm_session=${token}` };
  const client: Client = {
    get: (path) => fetch(base + path, { headers, redirect: 'manual' }),
    post: (path, fields) =>
      fetch(base + path, {
        method: 'POST',
        redirect: 'manual',
        headers: {
          ...headers,
          'content-type': 'application/x-www-form-urlencoded',
          'sec-fetch-site': 'same-origin',
        },
        body: new URLSearchParams({ _csrf: csrf, idempotencyKey: crypto.randomUUID(), ...fields }),
      }),
  };
  try {
    return await action(client);
  } finally {
    server.close();
  }
}

test('the deal form asks to confirm, then lands on the deals list with a notice', async () => {
  const world = buildWorld();
  const { actors, work } = world;
  const path = `/deals/${work.north.deal}/owner`;
  await withClient(world, actors.northManager, async (client) => {
    const form = { ownerId: actors.eastBanker.id, expectedVersion: '1' };
    const asked = await client.post(path, form);
    assert.equal(asked.status, 200);
    const text = await asked.text();
    assert.match(text, /You will no longer see this deal after the change/);
    assert.match(text, /name="confirmLeavesSight"/);
    const done = await client.post(path, { ...form, confirmLeavesSight: '1' });
    assert.equal(done.status, 303);
    assert.equal(done.headers.get('location'), '/deals?handedOff=1');
    const list = await client.get('/deals?handedOff=1');
    assert.match(await list.text(), /The deal was handed over/);
    assert.equal((await client.get(`/deals/${work.north.deal}`)).status, 404);
  });
});

test('owner pickers and the banker activity report leave out walled teams', async () => {
  const world = buildWorld();
  const { actors, work } = world;
  const name = actors.eastBanker.name;
  await withClient(world, actors.northManager, async (client) => {
    const page = await (await client.get(`/deals/${work.north.deal}`)).text();
    // The other-team banner names who holds walled work on purpose; the owner picker must not.
    const deal = page.replace(/<div class="relationship-banner"[\s\S]*?<\/div>/, '');
    assert.doesNotMatch(deal, new RegExp(name));
    assert.match(deal, new RegExp(actors.southBanker.name));
    const report = await (await client.get('/reports/activity')).text();
    assert.doesNotMatch(report, new RegExp(name));
    assert.doesNotMatch(await (await client.get('/loans/new')).text(), new RegExp(name));
  });
  await withClient(world, ADMIN, async (client) => {
    const deal = await (await client.get(`/deals/${work.north.deal}`)).text();
    assert.match(deal, new RegExp(name));
  });
});

test('the handover page previews the work and refuses people out of sight', async () => {
  const world = buildWorld();
  const { actors } = world;
  const base = `/admin/users/${actors.northBanker.id}/handover`;
  await withClient(world, actors.northManager, async (client) => {
    const picker = await (await client.get(base)).text();
    assert.doesNotMatch(picker, new RegExp(actors.eastBanker.name));
    assert.match(picker, new RegExp(actors.southBanker.name));
    const preview = await (await client.get(`${base}?to=${actors.southBanker.id}`)).text();
    assert.match(preview, /Open deals\s+\(1\)/);
    assert.equal((await client.get(`/admin/users/${actors.eastBanker.id}/handover`)).status, 404);
    const posted = await client.post(base, {
      toId: actors.southBanker.id,
      include: 'deals',
    });
    assert.equal(posted.status, 303);
    assert.match(posted.headers.get('location') ?? '', /done=1/);
  });
  assert.equal(
    ownerOf(world.db, 'deals', 'owner_id', world.work.north.deal),
    actors.southBanker.id,
  );
});

test('every link in the menu opens for the role that sees it', async () => {
  const world = buildWorld();
  const { actors } = world;
  const people = [ADMIN, actors.northManager, actors.northBanker, actors.northAnalyst];
  for (const actor of people) {
    await withClient(world, actor, async (client) => {
      const home = await (await client.get('/')).text();
      const nav = home.slice(home.indexOf('aria-label="Main"'), home.indexOf('</nav>'));
      const links = [...nav.matchAll(/href="(\/[^"]*)"/g)].map((match) => match[1] as string);
      for (const href of links) {
        const { status } = await client.get(href);
        assert.ok(status < 400, `${actor.role} ${href} answered ${status}`);
      }
    });
  }
});

test('managers read their own line of teams; bankers do not', async () => {
  const world = buildWorld();
  const { actors } = world;
  await withClient(world, actors.northManager, async (client) => {
    const response = await client.get('/teams');
    assert.equal(response.status, 200);
    const text = await response.text();
    assert.match(text, /North/);
    assert.doesNotMatch(text, /East/);
  });
  await withClient(world, actors.northBanker, async (client) => {
    assert.equal((await client.get('/teams')).status, 403);
  });
});
