/**
 * Two demo events with a few "met at" meetings across teams, one in the walled Special Assets team,
 * so the event page shows what each viewer may see. Built through the real commands.
 */
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { runCommand } from '../commands/index.ts';
import type { DemoUserKey } from './seed-data.ts';
import { dateText } from '../domain/time-format.ts';

type Ids = { id: string };
type Met = {
  event: 0 | 1;
  who: DemoUserKey;
  company: number;
  contact: 0 | 1;
  followUp: 'open' | 'done' | 'none';
};

const EVENTS = [
  { name: 'Chamber of Commerce breakfast', daysAgo: 12, location: 'Dayton Convention Center' },
  { name: "Builders' association mixer", daysAgo: 30, location: 'Toledo Union Hall' },
] as const;

const MEETINGS: readonly Met[] = [
  { event: 0, who: 'priya', company: 0, contact: 0, followUp: 'open' },
  { event: 0, who: 'priya', company: 4, contact: 0, followUp: 'none' },
  { event: 0, who: 'tom', company: 6, contact: 1, followUp: 'open' },
  { event: 0, who: 'renee', company: 3, contact: 0, followUp: 'open' },
  { event: 1, who: 'tom', company: 7, contact: 0, followUp: 'done' },
  { event: 1, who: 'priya', company: 1, contact: 0, followUp: 'open' },
  { event: 1, who: 'renee', company: 10, contact: 0, followUp: 'none' },
];

function addDays(iso: string, days: number): string {
  const date = new Date(`${iso}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function exec(db: DatabaseSync, actor: Actor, command: string, input: unknown, version?: number) {
  const request = { command, idempotencyKey: randomUUID(), input, expectedVersion: version };
  return runCommand(db, actor, request) as Ids;
}

function finishFollowUp(db: DatabaseSync, actor: Actor, contactId: string): void {
  const task = db
    .prepare("SELECT id FROM tasks WHERE contact_id = ? AND type = 'follow_up' ORDER BY rowid DESC")
    .get(contactId) as Ids;
  exec(db, actor, 'task.complete', { id: task.id }, 1);
}

type Directory = { companies: string[]; contacts: string[][] };

export function seedEvents(
  db: DatabaseSync,
  people: Map<DemoUserKey, Actor>,
  today: string,
  shared: Directory,
): void {
  const manager = people.get('marcus') as Actor;
  const events = EVENTS.map((entry) =>
    exec(db, manager, 'event.create', {
      name: entry.name,
      heldOn: addDays(today, -entry.daysAgo),
      location: entry.location,
    }),
  );
  for (const meeting of MEETINGS) {
    const actor = people.get(meeting.who) as Actor;
    const event = EVENTS[meeting.event];
    const contactId = shared.contacts[meeting.company]?.[meeting.contact];
    exec(db, actor, 'activity.log', {
      kind: 'meeting',
      subject: `Met at ${event.name} on ${dateText(addDays(today, -event.daysAgo))}`,
      occurredAt: addDays(today, -event.daysAgo),
      companyId: shared.companies[meeting.company],
      contactId,
      eventId: events[meeting.event]?.id,
      ...(meeting.followUp === 'none'
        ? {}
        : { followUpWhen: 'custom', followUpDate: addDays(today, 3) }),
    });
    if (meeting.followUp === 'done') {
      finishFollowUp(db, actor, contactId as string);
    }
  }
}
