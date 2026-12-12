/** Demo prospecting lists, built through the real commands. */
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { runCommand } from '../commands/index.ts';

type Broker = {
  first: string;
  last: string;
  firm: number;
  status: string;
  /** Days since the last call or email; null for never contacted. */
  contactedDaysAgo: number | null;
  /** Days from today to the next follow-up; negative is overdue. */
  followUpInDays: number | null;
  note: string;
};

const BROKER_FIRMS = ['Harbor Point Commercial Brokers', 'Lakeshore Capital Partners'] as const;

const BROKERS: readonly Broker[] = [
  {
    first: 'Caleb',
    last: 'Whitford',
    firm: 0,
    status: 'responded',
    contactedDaysAgo: 4,
    followUpInDays: 3,
    note: 'Sends owner-occupied CRE deals under $3M.',
  },
  {
    first: 'Mei',
    last: 'Tanaka',
    firm: 0,
    status: 'contacted',
    contactedDaysAgo: 41,
    followUpInDays: -5,
    note: 'Left a voicemail; try email next.',
  },
  {
    first: 'Rafael',
    last: 'Ortega',
    firm: 0,
    status: 'researching',
    contactedDaysAgo: null,
    followUpInDays: 6,
    note: '',
  },
  {
    first: 'Beth',
    last: 'Lindqvist',
    firm: 1,
    status: 'meeting_set',
    contactedDaysAgo: 12,
    followUpInDays: 9,
    note: 'Coffee booked; bring the SBA rate sheet.',
  },
  {
    first: 'Joel',
    last: 'Abernathy',
    firm: 1,
    status: 'new',
    contactedDaysAgo: 75,
    followUpInDays: null,
    note: '',
  },
  {
    first: 'Sana',
    last: 'Haddad',
    firm: 1,
    status: 'not_now',
    contactedDaysAgo: 33,
    followUpInDays: 45,
    note: 'Placing deals elsewhere until spring.',
  },
];

const BORROWER_STATUSES = ['contacted', 'new', 'responded', 'researching', 'new'] as const;

function addDays(iso: string, days: number): string {
  const date = new Date(`${iso}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

type Context = { db: DatabaseSync; actor: Actor; today: string };

function exec(context: Context, command: string, input: Record<string, unknown>, version?: number) {
  return runCommand(context.db, context.actor, {
    command,
    idempotencyKey: randomUUID(),
    input,
    expectedVersion: version,
  }) as { id: string; ids?: string[] };
}

function entryVersion(db: DatabaseSync, id: string): number {
  return (
    db.prepare('SELECT version FROM prospect_entries WHERE id = ?').get(id) as { version: number }
  ).version;
}

function seedBrokers(context: Context): void {
  const list = exec(context, 'prospectList.create', {
    name: 'Brokers to reach this quarter',
    description: 'Commercial brokers who could send us deals.',
  });
  for (const broker of BROKERS) {
    const slug = `${broker.first}.${broker.last}`.toLowerCase();
    const contact = exec(context, 'contact.create', {
      firstName: broker.first,
      lastName: broker.last,
      title: `Broker, ${BROKER_FIRMS[broker.firm]}`,
      email: `${slug}@${BROKER_FIRMS[broker.firm]?.toLowerCase().replace(/[^a-z]+/g, '-')}.test`,
    });
    const entry = exec(context, 'prospectEntry.add', { listId: list.id, contactIds: [contact.id] });
    const id = entry.id;
    exec(context, 'prospectEntry.setStatus', { id, status: broker.status }, 1);
    if (broker.followUpInDays !== null) {
      const date = addDays(context.today, broker.followUpInDays);
      exec(context, 'prospectEntry.setFollowUp', { id, date }, entryVersion(context.db, id));
    }
    if (broker.note) {
      exec(context, 'prospectEntry.note', { id, note: broker.note }, entryVersion(context.db, id));
    }
    if (broker.contactedDaysAgo !== null) {
      exec(context, 'activity.log', {
        kind: 'call',
        occurredAt: `${addDays(context.today, -broker.contactedDaysAgo)}T15:00`,
        subject: 'Intro call',
        contactId: contact.id,
        direction: 'outbound',
        callOutcome: 'connected',
        durationMinutes: 10,
      });
    }
  }
}

function seedBorrowers(context: Context, companyIds: string[]): void {
  const list = exec(context, 'prospectList.create', {
    name: 'Borrower prospects',
    description: 'Companies we would like to lend to.',
  });
  exec(context, 'prospectEntry.add', { listId: list.id, companyIds });
  const entries = context.db
    .prepare('SELECT id FROM prospect_entries WHERE list_id = ? ORDER BY created_at, id')
    .all(list.id) as { id: string }[];
  entries.forEach((entry, index) => {
    const status = BORROWER_STATUSES[index % BORROWER_STATUSES.length] ?? 'new';
    exec(context, 'prospectEntry.setStatus', { id: entry.id, status }, 1);
    const date = addDays(context.today, index * 4 - 2);
    exec(context, 'prospectEntry.setFollowUp', { id: entry.id, date }, 2);
  });
}

const CHAMBER_FINDS = ['Riverbend Dental Group', 'Summit Auto Detailing'] as const;

/** Two businesses found on a directory (no contact yet), and an archived list. */
function seedChamberAndArchive(context: Context): void {
  const chamber = exec(context, 'prospectList.create', {
    name: 'Chamber of commerce finds',
    description: 'Businesses from the chamber directory; no contact yet.',
  });
  const companyIds = CHAMBER_FINDS.map(
    (legalName) => exec(context, 'company.create', { legalName, entityType: 'llc' }).id,
  );
  exec(context, 'prospectEntry.add', { listId: chamber.id, companyIds });
  const old = exec(context, 'prospectList.create', { name: 'Last year trade show leads' });
  exec(context, 'prospectList.archive', { id: old.id }, 1);
}

/** The accountants and attorneys to see this quarter, with a lunch, a call and a task on file. */
function seedReferralSources(context: Context): void {
  const sources = context.db
    .prepare(
      `SELECT id, name FROM referral_sources WHERE kind IN ('cpa', 'attorney') AND active = 1
       ORDER BY name`,
    )
    .all() as { id: string; name: string }[];
  const list = exec(context, 'prospectList.create', {
    name: 'CPAs and attorneys to see this quarter',
    description: 'Referral sources worth a lunch before year end.',
  });
  exec(context, 'prospectEntry.add', {
    listId: list.id,
    referralSourceIds: sources.map((s) => s.id),
  });
  const [first, second] = sources;
  exec(context, 'activity.log', {
    kind: 'meeting',
    occurredAt: `${addDays(context.today, -40)}T12:00`,
    subject: 'Lunch to talk about her clients with SBA needs',
    referralSourceId: first!.id,
    durationMinutes: 60,
  });
  exec(context, 'activity.log', {
    kind: 'call',
    occurredAt: `${addDays(context.today, -6)}T10:00`,
    subject: 'Thanked for the last referral',
    referralSourceId: second!.id,
    direction: 'outbound',
    callOutcome: 'connected',
    durationMinutes: 8,
  });
  exec(context, 'task.create', {
    title: `Send ${first!.name} our year-end rate sheet`,
    type: 'follow_up',
    dueOn: addDays(context.today, 5),
    referralSourceId: first!.id,
  });
}

/** Lists for the first banker: six brokers, five borrower companies, two directory finds, one archived. */
export function seedProspecting(
  db: DatabaseSync,
  banker: Actor,
  today: string,
  companyIds: string[],
) {
  const context: Context = { db, actor: banker, today };
  seedBrokers(context);
  seedBorrowers(context, companyIds);
  seedChamberAndArchive(context);
  seedReferralSources(context);
}
