import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Actor } from '../src/auth/actor.ts';
import { ROOT_UNIT_ID, SYSTEM_SIGHT, sightOf } from '../src/auth/sight.ts';
import { loadComposeContext } from '../src/http/email-data.ts';
import { folderLink } from '../src/http/files-data.ts';
import { count, run, statusOf } from './helpers.ts';
import { addUnit, buildTeams, unguardedSql } from './sight-harness.ts';
import type { TeamsFixture } from './sight-harness.ts';
import { close, connect, get, post, signIn, start } from './files-harness.ts';

const LINK = {
  driveId: 'drive-1',
  itemId: 'item-1',
  name: 'Shared Co files',
  webUrl: 'https://example.sharepoint.com/shared-co',
};

function link(db: TeamsFixture['db'], actor: Actor, object: string, recordId: string) {
  return run(db, actor, 'recordFolder.link', { ...LINK, object, recordId });
}

test('a walled team links its own folder to a shared company; open teams share one', () => {
  const { db, actors, units, companyId } = buildTeams();
  const north = link(db, actors.northBanker, 'company', companyId);
  const east = link(db, actors.eastBanker, 'company', companyId);
  const rows = db.prepare('SELECT id, unit_id FROM record_folders').all();
  assert.equal(rows.length, 2);
  const unitOf = (id: string) => rows.find((row) => row.id === id)?.unit_id;
  assert.equal(unitOf(north.id), units.north);
  assert.equal(unitOf(east.id), units.east);
  const seen = (actor: Actor) => folderLink(db, sightOf(db, actor), 'company', companyId)?.id;
  assert.equal(seen(actors.northBanker), north.id);
  assert.equal(seen(actors.eastBanker), east.id);
  // South is open to North: it sees North's folder and may not add a second one.
  assert.equal(seen(actors.southBanker), north.id);
  assert.equal(
    statusOf(() => link(db, actors.southBanker, 'company', companyId)),
    409,
  );
  assert.equal(count(db, 'record_folders'), 2);
});

test('another team cannot link, unlink or share a folder it cannot see', () => {
  const { db, actors, deals } = buildTeams();
  const folder = link(db, actors.eastBanker, 'deal', deals.east);
  const audits = count(db, 'audit_log');
  const unlink = (actor: Actor) =>
    run(db, actor, 'recordFolder.unlink', { id: folder.id }, folder.version);
  for (const actor of [actors.northBanker, actors.southBanker]) {
    assert.equal(
      statusOf(() => unlink(actor)),
      404,
    );
    assert.equal(
      statusOf(() => run(db, actor, 'recordFolder.share', { id: folder.id })),
      404,
    );
    assert.equal(
      statusOf(() => link(db, actor, 'deal', deals.east)),
      404,
    );
  }
  assert.equal(count(db, 'audit_log'), audits);
  assert.equal(count(db, 'record_folders'), 1);
  unlink(actors.eastBanker);
  assert.equal(count(db, 'record_folders'), 0);
});

test('the folder table is unique per record and team and keeps its links and triggers', () => {
  const { db, units, deals, actors } = buildTeams();
  const insert = (unitId: string | null) =>
    db
      .prepare(
        `INSERT INTO record_folders (id, object, record_id, drive_id, item_id, name, web_url,
           owner_user_id, linked_by, created_at, updated_at, unit_id)
         VALUES (?, 'company', 'c-1', 'd', 'i', 'n', 'https://x', ?, ?, 'now', 'now', ?)`,
      )
      .run(crypto.randomUUID(), actors.northBanker.id, actors.northBanker.id, unitId);
  insert(units.north);
  insert(units.east);
  assert.throws(() => insert(units.north), /UNIQUE/);
  db.prepare("DELETE FROM record_folders WHERE record_id = 'c-1'").run();
  insert(null);
  const stamped = db
    .prepare("SELECT unit_id FROM record_folders WHERE record_id = 'c-1'")
    .get() as {
    unit_id: string;
  };
  assert.equal(stamped.unit_id, units.north, 'the trigger stamps the linking user unit');
  const refs = db.prepare('PRAGMA foreign_key_list(folder_shares)').all();
  assert.ok(refs.some((ref) => ref.table === 'record_folders'));
  link(db, actors.northBanker, 'deal', deals.north);
  db.prepare('UPDATE deals SET unit_id = ? WHERE id = ?').run(units.south, deals.north);
  const moved = db
    .prepare("SELECT unit_id FROM record_folders WHERE object = 'deal' AND record_id = ?")
    .get(deals.north) as { unit_id: string };
  assert.equal(moved.unit_id, units.south, 'a deal folder follows its deal');
});

test('compose context never names a deal the viewer cannot see', () => {
  const { db, actors, deals, companyId } = buildTeams();
  const north = sightOf(db, actors.northBanker);
  const east = sightOf(db, actors.eastBanker);
  assert.equal(loadComposeContext(db, 'company', companyId, east).dealId, deals.east);
  // North and South each have an open deal there, so there is no single deal to name.
  assert.equal(loadComposeContext(db, 'company', companyId, north).dealId, null);
  assert.throws(() => loadComposeContext(db, 'deal', deals.east, north), /Deal not found/);
  assert.equal(loadComposeContext(db, 'deal', deals.east, SYSTEM_SIGHT).label, 'East deal');
  assert.equal(loadComposeContext(db, 'deal', deals.east, east).dealId, deals.east);
});

test('files and email SQL that touches work tables carries a sight marker', async () => {
  const { db, actors, deals, companyId } = buildTeams();
  const banker = actors.northBanker;
  const made = link(db, banker, 'company', companyId);
  const found = await unguardedSql(db, () => {
    const sight = sightOf(db, banker);
    folderLink(db, sight, 'company', companyId);
    loadComposeContext(db, 'company', companyId, sight);
    loadComposeContext(db, 'deal', deals.north, sight);
    run(db, banker, 'recordFolder.unlink', { id: made.id }, made.version);
  });
  assert.deepEqual(found, []);
});

async function walledPriya() {
  const harness = await start();
  const wall = addUnit(harness.db, 'Walled', ROOT_UNIT_ID, true);
  harness.db.prepare("UPDATE users SET unit_id = ? WHERE email LIKE 'priya%'").run(wall);
  const priya = await signIn(harness, 'priya');
  const tom = await signIn(harness, 'tom');
  await connect(harness, priya);
  await connect(harness, tom);
  return { harness, priya, tom, deal: harness.seed.deals[8] ?? '' };
}

test('a hidden deal answers 404 on its files and email routes, and OneDrive is never called', async () => {
  const { harness, priya, tom, deal } = await walledPriya();
  const calls = harness.drive.length;
  for (const path of [`/deals/${deal}/email`, `/deals/${deal}/files/share?item=x`]) {
    assert.equal((await get(harness, priya, path)).status, 404, path);
  }
  for (const verb of ['create', 'link', 'unlink', 'upload', 'copy', 'share-folder']) {
    assert.equal((await post(harness, priya, `/deals/${deal}/files/${verb}`)).status, 404, verb);
  }
  assert.equal((await get(harness, priya, `/deals/${deal}/files/download?item=x`)).status, 404);
  assert.equal(harness.drive.length, calls);
  assert.equal((await get(harness, tom, `/deals/${deal}/email`)).status, 200);
  await close(harness);
});

test('a shared company shows no folder or deal of another team, on its page or in compose', async () => {
  const { harness, priya, tom, deal } = await walledPriya();
  const row = harness.db
    .prepare('SELECT company_id AS id, name FROM deals WHERE id = ?')
    .get(deal) as { id: string; name: string };
  const open = await (await get(harness, tom, `/companies/${row.id}`)).text();
  const walled = await (await get(harness, priya, `/companies/${row.id}`)).text();
  assert.ok(open.includes(row.name));
  assert.ok(!walled.includes(row.name));
  const compose = await get(harness, priya, `/companies/${row.id}/email`);
  assert.equal(compose.status, 200);
  assert.ok(!(await compose.text()).includes(row.name));
  await close(harness);
});
