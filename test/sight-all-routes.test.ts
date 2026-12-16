import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Actor } from '../src/auth/actor.ts';
import { routes } from '../src/http/routes.ts';
import { BUILDER_OBJECTS } from '../src/reports/builder-fields.ts';
import { fillPath, formFields, isGet, scopedRows, steady } from './sight-routes.ts';
import type { Variant } from './sight-routes.ts';
import { unguardedSql } from './sight-harness.ts';
import { startClient } from './sight-client.ts';
import { buildWorld } from './sight-world.ts';
import { teamWorks } from './sight-works.ts';
import type { Client, Reply } from './sight-client.ts';
import type { World } from './sight-world.ts';

const RANGE = 'from=2020-01-01&to=2030-12-31';

function viewersOf(world: World): Actor[] {
  const { northBanker, northManager, northAnalyst, southBanker } = world.actors;
  return [northBanker, northManager, northAnalyst, southBanker];
}

async function request(
  client: Client,
  actor: Actor,
  world: World,
  route: { method: string; pattern: string },
  variant: Variant,
): Promise<Reply> {
  const path = fillPath(route.pattern, world, variant);
  if (route.method === 'GET') {
    return steady(await client.get(actor, path));
  }
  return steady(await client.post(actor, path, formFields(world, variant)));
}

/** Every route of the application, as a person in another team would reach East's records. */
async function probeEveryRoute(world: World, client: Client): Promise<string[]> {
  const problems: string[] = [];
  for (const actor of viewersOf(world)) {
    for (const route of routes) {
      const label = `${actor.id} ${route.method} ${route.pattern}`;
      const hidden = await request(client, actor, world, route, 'east');
      const missing = await request(client, actor, world, route, 'missing');
      if (JSON.stringify(hidden) !== JSON.stringify(missing)) {
        problems.push(
          `${label}: East's id answers ${hidden.status}, a missing id ${missing.status}`,
        );
      }
      for (const canary of world.canaries) {
        if (hidden.text.includes(canary)) {
          problems.push(`${label}: the body names "${canary}"`);
        }
      }
    }
  }
  return problems;
}

test('every route answers East ids exactly as it answers ids that do not exist', async () => {
  const world = buildWorld();
  const client = await startClient(world.db);
  try {
    const before = scopedRows(world.db);
    const unguarded = await unguardedSql(world.db, async () => {
      assert.deepEqual(await probeEveryRoute(world, client), []);
    });
    assert.deepEqual(unguarded, []);
    const after = scopedRows(world.db);
    for (const [key, row] of before) {
      assert.equal(after.get(key), row, `${key} changed`);
    }
  } finally {
    client.close();
  }
});

test('the JSON command API treats a hidden record as a missing one', async () => {
  const world = buildWorld();
  const client = await startClient(world.db);
  try {
    const attempt = (dealId: string) =>
      client.command(world.actors.northBanker, {
        command: 'deal.update',
        idempotencyKey: crypto.randomUUID(),
        expectedVersion: 1,
        input: { id: dealId, name: 'Hijacked', product: 'term_loan' },
      });
    const hidden = steady(await attempt(world.work.east.deal));
    const missing = steady(await attempt(crypto.randomUUID()));
    assert.equal(hidden.status, 404);
    assert.deepEqual(hidden, missing);
  } finally {
    client.close();
  }
});

/** GET paths with every filter variant that could pull in another team's work. */
function extraPaths(world: World): string[] {
  const east = world.actors.eastBanker.id;
  const list = [
    `/deals?owner=${east}`,
    '/deals?show=all',
    '/deals.csv?show=all',
    `/deals.csv?owner=${east}`,
    `/tasks?owner=${east}`,
    '/tasks?show=all',
    `/loans?owner=${east}`,
    '/loans.csv',
    '/search?q=East',
    '/search?q=LOAN&type=loans',
    '/search?q=deal&type=deals',
    '/search?q=Shared',
    '/activities?q=East',
    `/companies/${world.companyId}?days=30`,
    `/reports/builder?object=deals&col=name&col=amount&group=team`,
  ];
  for (const object of BUILDER_OBJECTS) {
    const first = object.fields[0]!.key;
    list.push(`/reports/builder?object=${object.key}&col=${first}&group=${first}`);
  }
  for (const slug of [
    'pipeline',
    'conversion',
    'cycle-time',
    'referrals',
    'maturities',
    'activity',
  ]) {
    list.push(`/reports/${slug}?${RANGE}&owner=${east}`, `/reports/${slug}.csv?${RANGE}`);
  }
  return list;
}

/** Every GET route, filled with the viewer's own team's ids, plus the filter variants. */
function nonInterferencePaths(world: World): string[] {
  const own = routes
    .filter(isGet)
    .map((route) => fillPath(route.pattern, world, 'north'))
    .filter((path) => !path.startsWith('/auth/') && path !== '/healthz');
  return [...own, ...extraPaths(world)];
}

/** Where each changed page first differs, so a failure names what leaked. */
function firstDifferences(
  before: Record<string, Reply>,
  after: Record<string, Reply>,
  paths: string[],
): string {
  return paths
    .map((path) => {
      const was = JSON.stringify(before[path]);
      const now = JSON.stringify(after[path]);
      let index = 0;
      while (index < was.length && was[index] === now[index]) {
        index += 1;
      }
      const start = Math.max(0, index - 120);
      return `${path}\n  before: ${was.slice(start, index + 120)}\n  after:  ${now.slice(start, index + 120)}`;
    })
    .join('\n');
}

async function crawlAll(world: World, client: Client, viewer: Actor) {
  const pages: Record<string, Reply> = {};
  // A first visit to each record page logs the viewer's view, so the New menu's Recent list is settled.
  const recordPage = /^\/(companies|contacts|deals|loans)\/[0-9a-f-]{36}$/;
  for (const path of nonInterferencePaths(world).filter((item) => recordPage.test(item))) {
    await client.get(viewer, path);
  }
  for (const path of nonInterferencePaths(world)) {
    pages[path] = steady(await client.get(viewer, path));
  }
  return pages;
}

test('no North page changes by a byte when East works, and a South change does show', async () => {
  const world = buildWorld();
  const client = await startClient(world.db);
  try {
    const viewers = viewersOf(world).slice(0, 3);
    const before = new Map<string, Record<string, Reply>>();
    for (const viewer of viewers) {
      before.set(viewer.id, await crawlAll(world, client, viewer));
    }
    teamWorks(world, world.actors.eastBanker, 'East');
    for (const viewer of viewers) {
      const after = await crawlAll(world, client, viewer);
      const changed = Object.keys(after).filter(
        (path) => JSON.stringify(after[path]) !== JSON.stringify(before.get(viewer.id)![path]),
      );
      assert.deepEqual(
        changed,
        [],
        `${viewer.id}\n${firstDifferences(before.get(viewer.id)!, after, changed)}`,
      );
    }
    const manager = world.actors.northManager;
    teamWorks(world, world.actors.southBanker, 'South');
    const moved = await crawlAll(world, client, manager);
    const changed = Object.keys(moved).filter(
      (path) => JSON.stringify(moved[path]) !== JSON.stringify(before.get(manager.id)![path]),
    );
    assert.ok(changed.length >= 10, changed.join(' '));
    for (const path of ['/', '/loans', '/activities', '/vendors/orders']) {
      assert.ok(changed.includes(path), `${path} did not change`);
    }
  } finally {
    client.close();
  }
});

test('every statement behind every GET route carries the sight marker', async () => {
  const world = buildWorld();
  const client = await startClient(world.db);
  try {
    for (const viewer of [world.actors.northBanker, world.actors.eastManager]) {
      const unguarded = await unguardedSql(world.db, () => crawlAll(world, client, viewer));
      assert.deepEqual(unguarded, [], viewer.id);
    }
  } finally {
    client.close();
  }
});
