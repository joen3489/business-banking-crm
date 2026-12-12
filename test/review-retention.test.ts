import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { insertRow } from '../src/commands/shared.ts';
import { sweepEnrichment } from '../src/enrichment/sweep.ts';
import { world } from './sequence-harness.ts';
import type { World } from './sequence-harness.ts';
import { run } from './helpers.ts';

const NOW = '2026-01-05T10:00:00.000Z';
const LATER = new Date('2027-06-01T00:00:00.000Z');
const DAYS = { apollo: 30, relpro: 30, viq: 30 };
const REASON = 'Found by Apollo; nobody acted on it within the retention period';

function apollo(w: World, name: string): string {
  const [first = '', last = ''] = name.split(' ');
  const id = insertRow(w.db, 'contacts', NOW, {
    first_name: first,
    last_name: last,
    display_name: name,
    name_normalized: name.toLowerCase(),
    created_by: w.marcus.id,
    found_by: 'apollo',
    found_by_user: w.marcus.id,
    apollo_person_id: `p-${randomUUID()}`,
  });
  insertRow(w.db, 'contact_methods', NOW, {
    contact_id: id,
    kind: 'email',
    value: `${first}@example.test`,
    value_normalized: `${first.toLowerCase()}@example.test`,
    is_primary: 1,
  });
  return id;
}

function scalarOf(db: DatabaseSync, sql: string): string {
  return String((db.prepare(sql).get() as { v: string }).v);
}

/** Each way a person can act on a contact, as the retention rule must see it. */
const ACTS: Record<string, (w: World, contactId: string) => void> = {
  task: (w, id) => {
    run(w.db, w.priya, 'task.create', {
      title: 'Call them',
      type: 'call',
      contactId: id,
      ownerId: w.priya.id,
    });
  },
  primary: (w, id) => {
    w.db.prepare('UPDATE deals SET primary_contact_id = ? WHERE id = ?').run(id, w.seed.deals[0]);
  },
  guarantor: (w, id) => {
    const loan = scalarOf(w.db, 'SELECT id AS v FROM loans LIMIT 1');
    w.db
      .prepare(
        `INSERT INTO loan_guarantors (id, loan_id, contact_id, guarantee, created_by, created_at, updated_at)
         VALUES (?, ?, ?, 'unlimited', ?, ?, ?)`,
      )
      .run(randomUUID(), loan, id, w.priya.id, NOW, NOW);
  },
  removedRole: (w, id) => {
    const input = { dealId: w.seed.deals[1], contactId: id, role: 'influencer' };
    run(w.db, w.priya, 'dealContact.add', input);
    run(w.db, w.priya, 'dealContact.remove', input);
  },
  referralSource: (w, id) => {
    w.db
      .prepare(
        `INSERT INTO referral_sources (id, kind, name, contact_id, created_by, created_at, updated_at)
         VALUES (?, 'cpa', 'Their firm', ?, ?, ?, ?)`,
      )
      .run(randomUUID(), id, w.priya.id, NOW, NOW);
  },
  membership: (w, id) => {
    w.db
      .prepare(
        `INSERT INTO memberships (id, member_number, contact_id, opened_on, created_by, created_at, updated_at)
         VALUES (?, ?, ?, '2026-01-01', ?, ?, ?)`,
      )
      .run(randomUUID(), `M-${randomUUID()}`, id, w.priya.id, NOW, NOW);
  },
  vendorContact: (w, id) => {
    w.db
      .prepare(
        `INSERT INTO deal_vendors (id, deal_id, vendor_id, category, contact_id, ordered_on, created_by, created_at, updated_at)
         VALUES (?, ?, ?, 'appraisal', ?, '2026-01-02', ?, ?, ?)`,
      )
      .run(
        randomUUID(),
        w.seed.deals[0],
        scalarOf(w.db, 'SELECT id AS v FROM vendors LIMIT 1'),
        id,
        w.priya.id,
        NOW,
        NOW,
      );
  },
  customValue: (w, id) => {
    const field = randomUUID();
    w.db
      .prepare(
        `INSERT INTO custom_fields (id, object, key, label, kind, position, created_at, updated_at)
         VALUES (?, 'contact', ?, 'Note', 'text', 1, ?, ?)`,
      )
      .run(field, `k${field.slice(0, 8)}`, NOW, NOW);
    w.db
      .prepare(
        `INSERT INTO custom_values (object, record_id, field_id, value, updated_at)
         VALUES ('contact', ?, ?, 'prefers calls', ?)`,
      )
      .run(id, field, NOW);
  },
  personEdit: (w, id) => {
    w.db
      .prepare(
        `INSERT INTO audit_log (at, actor_id, actor_role, command, record_type, record_id, before_json, after_json)
         VALUES (?, ?, 'banker', 'contact.update', 'contact', ?, '{}', '{}')`,
      )
      .run(NOW, w.priya.id, id);
  },
  enrollment: (w, id) => {
    const sequence = scalarOf(w.db, 'SELECT id AS v FROM sequences LIMIT 1');
    w.db
      .prepare(
        `INSERT INTO sequence_enrollments
           (id, sequence_id, contact_id, email, enrolled_by, status, pause_reason, started_at, created_at, updated_at)
         VALUES (?, ?, ?, 'x@example.test', ?, 'paused', 'manual', ?, ?, ?)`,
      )
      .run(randomUUID(), sequence, id, w.priya.id, NOW, NOW, NOW);
  },
  activity: (w, id) => {
    const activity = scalarOf(w.db, 'SELECT id AS v FROM activities LIMIT 1');
    w.db
      .prepare(
        `INSERT INTO activity_links (id, activity_id, contact_id, link_source, created_by, created_at)
         VALUES (?, ?, ?, 'manual', ?, ?)`,
      )
      .run(randomUUID(), activity, id, w.priya.id, NOW);
  },
};

test('retention archives only the idle Apollo contact, and keeps every contact a person acted on', async () => {
  const w = await world();
  const idle = apollo(w, 'Idle Person');
  const acted: Record<string, string> = {};
  for (const [name, act] of Object.entries(ACTS)) {
    acted[name] = apollo(w, `${name} Person`);
    act(w, acted[name]);
  }
  sweepEnrichment(w.db, DAYS, LATER);
  const archived = (id: string) =>
    (
      w.db.prepare('SELECT archived_at FROM contacts WHERE id = ?').get(id) as {
        archived_at: string | null;
      }
    ).archived_at !== null;
  const wronglyArchived = Object.entries(acted)
    .filter(([, id]) => archived(id))
    .map(([name]) => name);
  assert.deepEqual(wronglyArchived, [], 'contacts a person acted on were archived');
  assert.equal(archived(idle), true, 'the idle contact is archived');
});

test('each archived contact is archived by the sweep command, with one audit entry and the reason', async () => {
  const w = await world();
  const idle = [apollo(w, 'Idle One'), apollo(w, 'Idle Two')];
  sweepEnrichment(w.db, DAYS, LATER);
  for (const id of idle) {
    const entries = w.db
      .prepare(
        `SELECT actor_id, command, after_json FROM audit_log
         WHERE record_type = 'contact' AND record_id = ?`,
      )
      .all(id) as { actor_id: string; command: string; after_json: string }[];
    assert.equal(entries.length, 1, 'one audit entry for the archive');
    assert.equal(entries[0]?.command, 'enrichment.sweep');
    assert.equal(entries[0]?.actor_id, 'system:enrichment');
    assert.equal((JSON.parse(entries[0]?.after_json ?? '{}') as { reason: string }).reason, REASON);
  }
});

test('every table that points at a contact is covered by the retention rule, or says why not', async () => {
  const { CONTACT_ACTED_ON, CONTACT_LINKS_NOT_ACTS } =
    await import('../src/enrichment/retention-contacts.ts');
  const w = await world();
  const tables = w.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as {
    name: string;
  }[];
  const pointing: string[] = [];
  for (const { name } of tables) {
    const keys = w.db.prepare(`PRAGMA foreign_key_list(${name})`).all() as {
      table: string;
      from: string;
    }[];
    pointing.push(
      ...keys.filter((key) => key.table === 'contacts').map((key) => `${name}.${key.from}`),
    );
  }
  const covered = new Set<string>([
    ...CONTACT_ACTED_ON.map(([table, column]) => `${table}.${column}`),
    ...Object.keys(CONTACT_LINKS_NOT_ACTS).map((table) => `${table}.contact_id`),
  ]);
  const missing = pointing.filter((key) => !covered.has(key));
  assert.deepEqual(
    missing,
    [],
    'a table points at contacts and the retention rule does not cover it',
  );
});
