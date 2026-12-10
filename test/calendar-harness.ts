import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { syncConnection } from '../src/mail/sync-runner.ts';
import type { SyncDeps } from '../src/mail/sync-runner.ts';
import type { Actor } from '../src/auth/actor.ts';
import { FakeGraph, connectMailbox, deltaPage } from './fake-graph.ts';
import { freshDatabase } from './helpers.ts';

const STAMP = '2026-12-01T00:00:00.000Z';
const DELTA = 'https://graph.microsoft.com/v1.0/me/mailFolders';
let counter = 0;

export function insert(
  db: DatabaseSync,
  table: string,
  values: Record<string, string | number>,
): string {
  const id = randomUUID();
  const all = { id, created_by: 'test', created_at: STAMP, updated_at: STAMP, ...values };
  const columns = Object.keys(all);
  db.prepare(
    `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
  ).run(...Object.values(all));
  return id;
}

export function addContact(db: DatabaseSync, name: string, email: string): string {
  const id = insert(db, 'contacts', { display_name: name, name_normalized: name.toLowerCase() });
  db.prepare(
    `INSERT INTO contact_methods (id, contact_id, kind, value, value_normalized, created_at, updated_at)
     VALUES (?, ?, 'email', ?, ?, ?, ?)`,
  ).run(randomUUID(), id, email, email.toLowerCase(), STAMP, STAMP);
  return id;
}

export function addCompanyOf(db: DatabaseSync, name: string, contactId: string): string {
  const id = insert(db, 'companies', { legal_name: name, name_normalized: name.toLowerCase() });
  db.prepare(
    `INSERT INTO company_contacts (id, company_id, contact_id, role, created_at, updated_at)
     VALUES (?, ?, ?, 'owner', ?, ?)`,
  ).run(randomUUID(), id, contactId, STAMP, STAMP);
  return id;
}

export function addOpenDeal(db: DatabaseSync, companyId: string, contactId: string): string {
  const stage = db
    .prepare('SELECT pipeline_id, id FROM pipeline_stages ORDER BY position LIMIT 1')
    .get() as { pipeline_id: string; id: string };
  const id = insert(db, 'deals', {
    name: 'Equipment loan',
    company_id: companyId,
    pipeline_id: stage.pipeline_id,
    stage_id: stage.id,
    product: 'term_loan',
    probability_bps: 1000,
    stage_entered_at: STAMP,
    origin: 'manual',
    status: 'open',
  });
  db.prepare(
    `INSERT INTO deal_contacts (deal_id, contact_id, role, created_by, created_at)
     VALUES (?, ?, 'owner', 'test', ?)`,
  ).run(id, contactId, STAMP);
  return id;
}

/** A Graph event as calendarView returns it; override any field. */
export function graphEvent(
  startAt: Date,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const id = randomUUID();
  const graphTime = (time: Date) => ({
    dateTime: time.toISOString().replace('Z', '0000'),
    timeZone: 'UTC',
  });
  return {
    id,
    iCalUId: `${id}@ical.test`,
    type: 'singleInstance',
    subject: 'Credit line review',
    start: graphTime(startAt),
    end: graphTime(new Date(startAt.getTime() + 3_600_000)),
    location: { displayName: 'Acme office' },
    organizer: { emailAddress: { address: 'banker@cu.example', name: 'Banker' } },
    attendees: [{ emailAddress: { address: 'owner@acme.example', name: 'Pat Owner' } }],
    isCancelled: false,
    sensitivity: 'normal',
    categories: [],
    lastModifiedDateTime: '2026-12-08T10:00:00Z',
    ...overrides,
  };
}

export type CalendarEnv = {
  db: DatabaseSync;
  graph: FakeGraph;
  id: string;
  deps: SyncDeps;
  actor: Actor;
};

export function setup(actor: Actor, mailbox = 'banker@cu.example', db = freshDatabase()) {
  const graph = new FakeGraph();
  const connected = connectMailbox(db, actor, graph, mailbox);
  const deps: SyncDeps = { ...connected.deps, calendar: true };
  return { db, graph, id: connected.connectionId, deps, actor };
}

/** Scripts empty mail folders and one calendar read, then runs a sync. */
export async function syncWith(env: CalendarEnv, events: Record<string, unknown>[]) {
  counter += 1;
  env.graph.on('mailFolders/inbox', () => deltaPage([], { delta: `${DELTA}/inbox/d${counter}` }));
  env.graph.on('mailFolders/sentitems', () =>
    deltaPage([], { delta: `${DELTA}/sentitems/d${counter}` }),
  );
  env.graph.on('/me/calendarView', () => Response.json({ value: events }));
  return syncConnection(env.db, env.id, env.deps);
}

export function inDays(days: number, hour = 15): Date {
  const day = new Date(Date.now() + days * 86_400_000);
  day.setUTCHours(hour, 0, 0, 0);
  return day;
}

export function skips(db: DatabaseSync): Record<string, number> {
  const rows = db
    .prepare(
      "SELECT reason, sum(count) AS n FROM mail_skip_counts WHERE reason LIKE 'event%' GROUP BY reason",
    )
    .all() as { reason: string; n: number }[];
  return Object.fromEntries(rows.map((row) => [row.reason, row.n]));
}
