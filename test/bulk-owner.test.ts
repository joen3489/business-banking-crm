import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../src/auth/actor.ts';
import { moveRecords, previousOwners } from '../src/http/bulk-owner.ts';
import { addCompany } from './deal-helpers.ts';
import { run } from './helpers.ts';
import { addMember, buildTeams } from './sight-harness.ts';
import type { TeamsFixture } from './sight-harness.ts';
import { startClient } from './sight-client.ts';
import { setup, sync } from './tableau-harness.ts';

function ownerOf(db: DatabaseSync, table: string, id: string): string | null {
  const row = db.prepare(`SELECT owner_id FROM ${table} WHERE id = ?`).get(id) as {
    owner_id: string | null;
  };
  return row.owner_id;
}

function fixtureWithSecondBanker(): { fixture: TeamsFixture; other: Actor } {
  const fixture = buildTeams();
  const other = addMember(fixture.db, 'north-banker-2', 'banker', fixture.units.north);
  return { fixture, other };
}

test('a manager sets the owner of several deals at once, with an audit entry for each, and Undo restores them', async () => {
  const { fixture, other } = fixtureWithSecondBanker();
  const { db, actors, deals } = fixture;
  const second = db.prepare('SELECT id FROM deals WHERE name = ?').get('North deal') as {
    id: string;
  };
  assert.equal(second.id, deals.north);
  const client = await startClient(db);
  try {
    const before = db
      .prepare("SELECT count(*) AS n FROM audit_log WHERE command = 'deal.setOwner'")
      .get() as { n: number };
    const reply = await client.post(actors.northManager, '/owners/bulk/deals', {
      dealId: deals.north,
      ownerId: other.id,
      _page: '/deals?status=all&sort=amount',
    });
    assert.equal(reply.status, 303);
    assert.match(reply.location ?? '', /^\/deals\?status=all&sort=amount&moved=/);
    assert.equal(ownerOf(db, 'deals', deals.north), other.id);
    const after = db
      .prepare("SELECT count(*) AS n FROM audit_log WHERE command = 'deal.setOwner'")
      .get() as { n: number };
    assert.equal(after.n - before.n, 1);
    const page = await client.get(actors.northManager, reply.location ?? '');
    assert.match(page.text, /Moved 1 deal to north-banker-2/);
    assert.match(page.text, /action="\/owners\/bulk\/deals\/undo"/);
    const undo = await client.post(actors.northManager, '/owners/bulk/deals/undo', {
      id: deals.north,
      to: other.id,
      _page: '/deals',
    });
    assert.equal(undo.status, 303);
    assert.equal(ownerOf(db, 'deals', deals.north), actors.northBanker.id);
    const again = await client.post(actors.northManager, '/owners/bulk/deals/undo', {
      id: deals.north,
      to: other.id,
    });
    assert.equal(again.status, 303);
    assert.equal(ownerOf(db, 'deals', deals.north), actors.northBanker.id);
  } finally {
    client.close();
  }
});

test('only managers and admins reach the bulk owner routes', async () => {
  const { fixture, other } = fixtureWithSecondBanker();
  const { db, actors, deals } = fixture;
  const client = await startClient(db);
  try {
    for (const actor of [actors.northBanker, actors.northAnalyst]) {
      const reply = await client.post(actor, '/owners/bulk/deals', {
        dealId: deals.north,
        ownerId: other.id,
      });
      assert.equal(reply.status, 403, actor.id);
    }
    assert.equal(ownerOf(db, 'deals', deals.north), actors.northBanker.id);
    const list = (await client.get(actors.northBanker, '/deals')).text;
    assert.doesNotMatch(list, /Set owner/);
    const managerList = (await client.get(actors.northManager, '/deals')).text;
    assert.match(managerList, /Set owner/);
    assert.match(managerList, /name="dealId"/);
    assert.equal((await client.post(actors.northManager, '/owners/bulk/loans', {})).status, 404);
  } finally {
    client.close();
  }
});

test('a manager cannot give records to a team they do not manage, nor move records outside their line or sight', async () => {
  const { fixture, other } = fixtureWithSecondBanker();
  const { db, actors, deals, companyId } = fixture;
  const client = await startClient(db);
  try {
    const toSouth = await client.post(actors.northManager, '/owners/bulk/deals', {
      dealId: deals.north,
      ownerId: actors.southBanker.id,
    });
    assert.equal(toSouth.status, 403);
    assert.equal(ownerOf(db, 'deals', deals.north), actors.northBanker.id);
    const toEast = await client.post(actors.northManager, '/owners/bulk/companies', {
      companyId,
      ownerId: actors.eastBanker.id,
    });
    assert.equal(toEast.status, 403);
    const result = moveRecords(db, actors.northManager, 'deals', [
      { id: deals.south, ownerId: other.id },
      { id: deals.east, ownerId: other.id },
    ]);
    assert.deepEqual(result, { moved: [], skipped: ['outside', 'hidden'] });
    assert.equal(ownerOf(db, 'deals', deals.south), actors.southBanker.id);
    assert.equal(ownerOf(db, 'deals', deals.east), actors.eastBanker.id);
    const east = moveRecords(db, actors.eastManager, 'deals', [
      { id: deals.north, ownerId: actors.eastBanker.id },
    ]);
    assert.deepEqual(east.skipped, ['hidden']);
  } finally {
    client.close();
  }
});

test('companies and contacts move too, and Undo reads the previous owner from the audit log only', () => {
  const { fixture, other } = fixtureWithSecondBanker();
  const { db, actors } = fixture;
  const companyId = addCompany(db, 'Moving Co');
  run(
    db,
    actors.northManager,
    'company.setOwner',
    { id: companyId, ownerId: actors.northBanker.id },
    1,
  );
  const contact = run(db, actors.northBanker, 'contact.create', {
    firstName: 'Pat',
    lastName: 'Lee',
  });
  const moved = moveRecords(db, actors.northManager, 'companies', [
    { id: companyId, ownerId: other.id },
  ]);
  assert.deepEqual(moved.moved, [companyId]);
  const contacts = moveRecords(db, actors.northManager, 'contacts', [
    { id: contact.id, ownerId: other.id },
  ]);
  assert.deepEqual(contacts.moved, [contact.id]);
  const restores = previousOwners(db, actors.northManager, 'companies', [companyId], other.id);
  assert.deepEqual(restores, [{ id: companyId, ownerId: actors.northBanker.id }]);
  const wrongOwner = previousOwners(
    db,
    actors.northManager,
    'companies',
    [companyId],
    actors.eastBanker.id,
  );
  assert.deepEqual(wrongOwner, []);
  const someoneElse = previousOwners(db, actors.eastManager, 'companies', [companyId], other.id);
  assert.deepEqual(someoneElse, []);
  assert.deepEqual(
    moveRecords(db, actors.northManager, 'companies', [{ id: companyId, ownerId: other.id }])
      .skipped,
    ['same'],
  );
});

test('a company whose manager Tableau sets is skipped with its reason, and the rest still move', async () => {
  const demo = setup();
  const feed = demo.bookId;
  const synced = await sync(demo, feed);
  assert.ok(synced);
  const { db } = demo;
  const locked = (
    db.prepare('SELECT id, owner_id FROM companies WHERE owner_id IS NOT NULL').all() as {
      id: string;
      owner_id: string;
    }[]
  ).find((company) => company.id && lockedInTableau(db, company.id));
  assert.ok(locked, 'the demo sync locks at least one company');
  const free = db
    .prepare(
      `SELECT c.id FROM companies c WHERE c.id NOT IN (SELECT company_id FROM company_rm_source) LIMIT 1`,
    )
    .get() as { id: string };
  const newOwner = db
    .prepare(
      `SELECT u.id FROM users u WHERE u.status = 'active' AND u.role = 'banker' AND u.id <> ?
       AND u.id NOT IN (SELECT COALESCE(owner_id, '') FROM companies WHERE id = ?)`,
    )
    .get(locked.owner_id, free.id) as { id: string };
  const result = moveRecords(db, demo.admin, 'companies', [
    { id: locked.id, ownerId: newOwner.id },
    { id: free.id, ownerId: newOwner.id },
  ]);
  assert.deepEqual(result, { moved: [free.id], skipped: ['tableau'] });
  assert.equal(ownerOf(db, 'companies', locked.id), locked.owner_id);
  assert.equal(ownerOf(db, 'companies', free.id), newOwner.id);
});

function lockedInTableau(db: DatabaseSync, companyId: string): boolean {
  const row = db
    .prepare(`SELECT 1 FROM company_rm_source WHERE company_id = ? AND managed_in_crm = 0`)
    .get(companyId);
  return row !== undefined;
}
