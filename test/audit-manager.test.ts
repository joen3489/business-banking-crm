import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import { ADMIN, run } from './helpers.ts';
import { startClient } from './sight-client.ts';
import { buildWorld } from './sight-world.ts';

function addAudit(
  db: DatabaseSync,
  entry: {
    actor: string;
    command: string;
    type: string;
    id: string;
    before?: object;
    after?: object;
  },
): void {
  db.prepare(
    `INSERT INTO audit_log (at, actor_id, actor_role, command, record_type, record_id, before_json, after_json)
     VALUES ('2026-11-15T15:00:00.000Z', ?, 'banker', ?, ?, ?, ?, ?)`,
  ).run(
    entry.actor,
    entry.command,
    entry.type,
    entry.id,
    entry.before ? JSON.stringify(entry.before) : null,
    entry.after ? JSON.stringify(entry.after) : null,
  );
}

test('a manager reads the audit report for their own line and no further', async () => {
  const world = buildWorld();
  const { db, actors, work } = world;
  run(
    db,
    actors.northBanker,
    'deal.update',
    {
      id: work.north.deal,
      name: 'North renamed',
      product: 'term_loan',
    },
    1,
  );
  run(
    db,
    actors.eastBanker,
    'deal.update',
    {
      id: work.east.deal,
      name: 'East renamed',
      product: 'term_loan',
    },
    1,
  );
  const client = await startClient(db);
  try {
    const manager = await client.get(actors.northManager, '/admin/audit');
    assert.equal(manager.status, 200);
    assert.match(manager.text, /North renamed/);
    assert.doesNotMatch(manager.text, /East renamed|east-banker/);
    assert.equal((await client.get(actors.northManager, '/admin/audit.csv')).status, 200);
    const east = await client.get(actors.eastManager, '/admin/audit');
    assert.match(east.text, /East renamed/);
    assert.doesNotMatch(east.text, /North renamed/);
    const admin = (await client.get(ADMIN, '/admin/audit')).text;
    assert.match(admin, /East renamed/);
    assert.equal((await client.get(actors.northBanker, '/admin/audit')).status, 403);
  } finally {
    client.close();
  }
});

test('a manager does not see a team they can see but do not manage', async () => {
  const world = buildWorld();
  const { db, actors, work } = world;
  run(
    db,
    actors.southBanker,
    'deal.update',
    {
      id: work.south.deal,
      name: 'South renamed',
      product: 'term_loan',
    },
    1,
  );
  const client = await startClient(db);
  try {
    const sees = (await client.get(actors.northBanker, `/deals/${work.south.deal}`)).status;
    assert.equal(sees, 200, 'South is open to North');
    const text = (await client.get(actors.northManager, '/admin/audit')).text;
    assert.doesNotMatch(text, /South renamed|south-banker/);
  } finally {
    client.close();
  }
});

test('a manager never gets mailbox or Special Assets rows, and the settings pages of other teams stay out', async () => {
  const world = buildWorld();
  const { db, actors, work } = world;
  addAudit(db, {
    actor: actors.northBanker.id,
    command: 'mail.connect',
    type: 'mail_connection',
    id: 'c1',
    after: { mailbox: 'north-banker@cu.example' },
  });
  addAudit(db, {
    actor: actors.eastBanker.id,
    command: 'loan.update',
    type: 'loan',
    id: work.east.loan,
    before: { balance_cents: 100 },
    after: { balance_cents: 987_654_300 },
  });
  const client = await startClient(db);
  try {
    const text = (await client.get(actors.northManager, '/admin/audit')).text;
    assert.doesNotMatch(text, /north-banker@cu\.example|9,876,543/);
    assert.doesNotMatch(text, /mail_connection|Mail connection/);
  } finally {
    client.close();
  }
});

test('the report opens on people only, and Everyone brings the system rows back', async () => {
  const world = buildWorld();
  const { db } = world;
  addAudit(db, {
    actor: 'system:tableau',
    command: 'tableau.prune',
    type: 'tableau_run',
    id: 'prune',
    after: { runs: 3 },
  });
  addAudit(db, {
    actor: 'test-someone',
    command: 'deal.move',
    type: 'deal',
    id: 'd1',
    before: { name: 'Plain deal', stage_id: 'a' },
    after: { name: 'Plain deal', stage_id: 'b' },
  });
  const client = await startClient(db);
  try {
    const people = (await client.get(ADMIN, '/admin/audit')).text;
    assert.match(people, /Changes by people/);
    assert.match(people, /Moved a deal&#39;s stage|Moved a deal's stage/);
    assert.doesNotMatch(people, />Deleted old Tableau data<\/td>/);
    const everyone = (await client.get(ADMIN, '/admin/audit?view=all')).text;
    assert.match(everyone, />Deleted old Tableau data<\/td>/);
    assert.doesNotMatch(people, /<code>deal\.move<\/code>/);
  } finally {
    client.close();
  }
});

test('plumbing fields are hidden and changed fields read as Label: before → after', async () => {
  const world = buildWorld();
  const { db } = world;
  addAudit(db, {
    actor: 'test-someone',
    command: 'deal.update',
    type: 'deal',
    id: 'd2',
    before: {
      name: 'Plumbing deal',
      amount_cents: 120_000_000,
      lease_token: 'ddae0d6b-aaaa',
      version: 3,
    },
    after: {
      name: 'Plumbing deal',
      amount_cents: 140_000_000,
      lease_token: 'ffff0d6b-bbbb',
      version: 4,
    },
  });
  const client = await startClient(db);
  try {
    const text = (await client.get(ADMIN, '/admin/audit')).text;
    assert.match(text, /Amount: \$1,200,000\.00 → \$1,400,000\.00/);
    assert.doesNotMatch(text, /Lease token|ddae0d6b|Version/i);
    const csv = (await client.get(ADMIN, '/admin/audit.csv')).text;
    assert.doesNotMatch(csv, /ddae0d6b/);
    assert.match(csv, /Changed a deal/);
  } finally {
    client.close();
  }
});

test('the Command filter lists plain labels in groups and filters by the stored command', async () => {
  const world = buildWorld();
  const { db } = world;
  addAudit(db, {
    actor: 'test-someone',
    command: 'deal.move',
    type: 'deal',
    id: 'd3',
    after: { name: 'Moved one' },
  });
  addAudit(db, {
    actor: 'test-someone',
    command: 'deal.win',
    type: 'deal',
    id: 'd4',
    after: { name: 'Won one' },
  });
  const client = await startClient(db);
  try {
    const page = (await client.get(ADMIN, '/admin/audit?command=deal.move')).text;
    assert.match(page, /<optgroup label="Deals">/);
    assert.match(page, /<option value="deal\.move" selected>\s*Moved a deal(&#39;|')s stage/);
    assert.doesNotMatch(page, />\s*deal\.move\s*</);
    assert.match(page, /Moved one/);
    assert.doesNotMatch(page, /Won one/);
  } finally {
    client.close();
  }
});
