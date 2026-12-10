import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../src/auth/actor.ts';
import { openDatabase } from '../src/db/connection.ts';
import { migrate } from '../src/db/migrate.ts';
import { createDemoMicrosoft } from '../src/demo/microsoft.ts';
import {
  connectDemoOutlook,
  demoRuntime,
  demoSyncDeps,
  ensureDemoUsers,
} from '../src/demo/runtime.ts';
import { seedDemo } from '../src/demo/seed.ts';
import type { DemoSeed } from '../src/demo/seed.ts';
import type { SequenceDeps } from '../src/sequences/runner.ts';
import { run } from './helpers.ts';

export type World = {
  db: DatabaseSync;
  seed: DemoSeed;
  priya: Actor;
  tom: Actor;
  marcus: Actor;
  lena: Actor;
  /** Every Graph request, as "METHOD url". */
  calls: string[];
  clock: { now: Date };
  deps: SequenceDeps;
  template: (name: string, subject: string, body: string) => string;
};

/** A seeded demo database, Priya connected to the demo Outlook, and a runner clock tests move. */
export async function world(start = '2026-12-14T15:00:00Z'): Promise<World> {
  const db = openDatabase(':memory:');
  migrate(db);
  const seed = seedDemo(db);
  // The demo's own enrollments stay out of the way of what a test sets up.
  db.prepare(
    "UPDATE sequence_enrollments SET status = 'paused', pause_reason = 'manual' WHERE status = 'active'",
  ).run();
  const people = ensureDemoUsers(db);
  const inner = createDemoMicrosoft().fetch;
  const calls: string[] = [];
  const fetcher = ((input: string | URL | Request, init?: RequestInit) => {
    calls.push(`${init?.method ?? 'GET'} ${String(input)}`);
    return inner(input, init);
  }) as typeof fetch;
  const auth = demoRuntime(db, fetcher);
  const priya = people.get('priya')!;
  await connectDemoOutlook(db, auth, priya);
  calls.length = 0;
  const clock = { now: new Date(start) };
  const deps: SequenceDeps = { ...demoSyncDeps(auth), clock: () => clock.now, send: true };
  const marcus = people.get('marcus')!;
  const template = (name: string, subject: string, body: string) =>
    run(db, marcus, 'emailTemplate.create', { name, subject, body, scope: 'shared' }).id;
  return {
    db,
    seed,
    priya,
    tom: people.get('tom')!,
    marcus,
    lena: people.get('lena')!,
    calls,
    clock,
    deps,
    template,
  };
}

export const sendCalls = (calls: string[]): number =>
  calls.filter((call) => /POST .*\/me\/messages\/[^/]+\/send$/.test(call)).length;

/** A shared sequence of the given steps (delay per step) over fresh shared templates. */
export function makeSequence(w: World, delays: number[], settings: Record<string, unknown> = {}) {
  const sequence = run(w.db, w.marcus, 'sequence.create', {
    name: `Sequence ${randomUUID().slice(0, 6)}`,
    scope: 'shared',
    ...settings,
  });
  delays.forEach((delay, index) => {
    const templateId = w.template(
      `T ${randomUUID().slice(0, 6)}`,
      `Touch ${index + 1} for {{contact.first_name}}`,
      `Hi {{contact.first_name}}, this is touch ${index + 1}. {{banker.name}}`,
    );
    run(w.db, w.marcus, 'sequenceStep.add', {
      sequenceId: sequence.id,
      templateId,
      delayBusinessDays: delay,
    });
  });
  return sequence.id;
}

export function enroll(w: World, sequenceId: string, contactIds: string[], actor = w.priya) {
  return run(w.db, actor, 'sequence.enroll', { sequenceId, contactIds }) as unknown as {
    enrolled: number;
    skipped: number;
  };
}

export const contactAt = (w: World, index: number): string => w.seed.contacts[index]![0]!;

/** Makes every open enrollment due at the clock. */
export function makeDue(w: World): void {
  w.db
    .prepare("UPDATE sequence_enrollments SET next_send_at = ? WHERE status = 'active'")
    .run(w.clock.now.toISOString());
}

export function enrollmentOf(w: World, contactId: string) {
  return w.db
    .prepare('SELECT * FROM sequence_enrollments WHERE contact_id = ? ORDER BY created_at DESC')
    .get(contactId) as {
    id: string;
    status: string;
    stop_reason: string | null;
    pause_reason: string | null;
    current_step: number;
    next_send_at: string | null;
  };
}
