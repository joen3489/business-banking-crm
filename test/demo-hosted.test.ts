import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { createApp } from '../src/http/app.ts';
import { seedDemo } from '../src/demo/seed.ts';
import { openDatabase } from '../src/db/connection.ts';
import { migrate } from '../src/db/migrate.ts';
import { buildDemoDatabase } from '../src/demo/build.ts';
import { syncDemoFeeds } from '../src/demo/hosted-sync.ts';
import { demoRuntime } from '../src/demo/runtime.ts';
import { demoAccessCodeMatches, demoRebuildOn, useDemoAccessCode } from '../src/demo/hosted.ts';

async function startDemo() {
  const db = openDatabase(':memory:');
  migrate(db);
  seedDemo(db);
  const server = createApp(db, 'demo');
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const userId = (
    db.prepare("SELECT id FROM users WHERE role = 'admin' LIMIT 1").get() as {
      id: string;
    }
  ).id;
  const signIn = (fields: Record<string, string>) =>
    fetch(`${base}/sign-in/demo`, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        'sec-fetch-site': 'same-origin',
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ user: userId, ...fields }).toString(),
    });
  return { db, server, base, signIn };
}

test('with an access code set, the demo sign-in refuses a missing or wrong code and accepts the right one', async () => {
  useDemoAccessCode('leadership-2026');
  const demo = await startDemo();
  try {
    const page = await (await fetch(`${demo.base}/sign-in`)).text();
    assert.match(page, /Access code/);
    const attempts: Record<string, string>[] = [{}, { code: 'wrong-code-123' }];
    for (const fields of attempts) {
      const refused = await demo.signIn(fields);
      assert.equal(refused.status, 303);
      assert.equal(refused.headers.get('location'), '/sign-in?code=wrong');
      assert.equal(refused.headers.get('set-cookie'), null);
    }
    const wrongPage = await (await fetch(`${demo.base}/sign-in?code=wrong`)).text();
    assert.match(wrongPage, /That access code is not right/);
    const accepted = await demo.signIn({ code: ' leadership-2026 ' });
    assert.equal(accepted.headers.get('location'), '/');
    assert.match(accepted.headers.get('set-cookie') ?? '', /=/);
  } finally {
    useDemoAccessCode(undefined);
    demo.server.close();
  }
});

test('without an access code the demo sign-in works as before', async () => {
  useDemoAccessCode(undefined);
  const demo = await startDemo();
  try {
    const page = await (await fetch(`${demo.base}/sign-in`)).text();
    assert.doesNotMatch(page, /Access code/);
    const accepted = await demo.signIn({});
    assert.equal(accepted.headers.get('location'), '/');
  } finally {
    demo.server.close();
  }
});

test('a short access code is refused, and a blank one means no code', () => {
  assert.throws(() => useDemoAccessCode('short'), /at least 8 characters/);
  useDemoAccessCode('   ');
  assert.equal(demoAccessCodeMatches(null), true);
});

test('CRM_DEMO_REBUILD=1 asks for a fresh demo database, which replaces the file at the path', async () => {
  assert.equal(demoRebuildOn({ CRM_DEMO_REBUILD: '1' }), true);
  assert.equal(demoRebuildOn({}), false);
  const folder = mkdtempSync(join(tmpdir(), 'crm-hosted-'));
  try {
    const path = join(folder, 'workspace.db');
    const first = await buildDemoDatabase(path);
    const db = openDatabase(path);
    const runs = db.prepare("SELECT count(*) AS n FROM tableau_runs WHERE status = 'ok'").get();
    assert.equal(runs?.n, 2, 'the build syncs both fictional Tableau feeds');
    const facts = db.prepare('SELECT count(*) AS n FROM client_facts').get() as { n: number };
    assert.ok(facts.n > 0, 'the Book of business has Tableau figures on a fresh demo');
    db.exec("UPDATE companies SET legal_name = 'Changed by a visitor'");
    db.close();
    await buildDemoDatabase(path);
    assert.ok(existsSync(path));
    const again = openDatabase(path);
    const changed = again
      .prepare("SELECT count(*) AS n FROM companies WHERE legal_name = 'Changed by a visitor'")
      .get() as { n: number };
    again.close();
    assert.equal(changed.n, 0);
    assert.ok(first.companies > 0);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('a hosted demo can sync its fictional Tableau feeds once, so the Book of business has figures', async () => {
  const db = openDatabase(':memory:');
  migrate(db);
  seedDemo(db);
  const runtime = demoRuntime(db).tableau;
  assert.ok(runtime, 'demo mode has a fake Tableau');
  const ran = await syncDemoFeeds(db, runtime);
  assert.ok(ran >= 1);
  const facts = db.prepare('SELECT count(*) AS n FROM client_facts').get() as { n: number };
  assert.ok(facts.n > 0);
});
