/**
 * Two personal sequences, so My sequences is not empty in the demo. Each banker writes their own two
 * templates and builds a two-touch sequence from them. Priya enrolled Yara Benedetti of Amberlight
 * Property Partners, whose real estate application she is working, after sending a term sheet: step
 * 1 went out two days ago and step 2 waits its turn. Tom's sequence has no one in it yet.
 */
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { runCommand } from '../commands/index.ts';
import { seedFirstSend, seedSequences } from './seed-sequences.ts';

const DAY_MS = 86_400_000;

type Touch = { name: string; subject: string; body: string; delay: number };
type Plan = { sequence: string; touches: readonly Touch[] };

const PRIYA_PLAN: Plan = {
  sequence: 'Term sheet follow-up, 2 touches',
  touches: [
    {
      name: 'Term sheet: any questions',
      subject: 'Questions on the term sheet, {{contact.first_name}}?',
      body: [
        'Hi {{contact.first_name}},',
        'Now that you have had a few days with the term sheet for {{company.name}}, are there any questions I can answer? I am glad to walk through the rate, the fees or the covenants on a short call.',
        'Thank you,\n{{banker.name}}',
      ].join('\n\n'),
      delay: 0,
    },
    {
      name: 'Term sheet: next steps',
      subject: 'Next steps for {{company.name}}',
      body: [
        'Hi {{contact.first_name}},',
        'When you are ready to move ahead, reply here and I will send the document checklist so we can start underwriting.',
        'Thank you,\n{{banker.name}}\n{{banker.email}}',
      ].join('\n\n'),
      delay: 4,
    },
  ],
};

const TOM_PLAN: Plan = {
  sequence: 'Renewal heads-up, 2 touches',
  touches: [
    {
      name: 'Renewal coming up',
      subject: 'Your line renewal, {{contact.first_name}}',
      body: [
        'Hi {{contact.first_name}},',
        'The line of credit for {{company.name}} comes up for renewal soon. To keep it on time, I will need this year’s financial statements. Could you send them when they are ready?',
        'Thank you,\n{{banker.name}}',
      ].join('\n\n'),
      delay: 0,
    },
    {
      name: 'Renewal reminder',
      subject: 'Checking in on the renewal for {{company.name}}',
      body: [
        'Hi {{contact.first_name}},',
        'A quick reminder about the renewal. If anything has changed at {{company.name}}, tell me and we will plan around it.',
        'Thank you,\n{{banker.name}}',
      ].join('\n\n'),
      delay: 5,
    },
  ],
};

function exec(db: DatabaseSync, actor: Actor, command: string, input: Record<string, unknown>) {
  return runCommand(db, actor, { command, idempotencyKey: randomUUID(), input }) as {
    id: string;
  };
}

/** The banker's own templates and a personal sequence built from them, through the real commands. */
function buildSequence(db: DatabaseSync, banker: Actor, plan: Plan): string {
  const sequence = exec(db, banker, 'sequence.create', { name: plan.sequence, scope: 'personal' });
  for (const touch of plan.touches) {
    const template = exec(db, banker, 'emailTemplate.create', {
      name: touch.name,
      subject: touch.subject,
      body: touch.body,
      scope: 'personal',
    });
    exec(db, banker, 'sequenceStep.add', {
      sequenceId: sequence.id,
      templateId: template.id,
      delayBusinessDays: touch.delay,
    });
  }
  return sequence.id;
}

function contactNamed(db: DatabaseSync, name: string): string {
  const row = db.prepare('SELECT id FROM contacts WHERE display_name = ?').get(name) as
    { id: string } | undefined;
  if (!row) {
    throw new Error(`No demo contact named ${name}`);
  }
  return row.id;
}

export function seedMySequences(db: DatabaseSync, priya: Actor, tom: Actor): void {
  const sequenceId = buildSequence(db, priya, PRIYA_PLAN);
  const startedAt = new Date(Date.now() - 2 * DAY_MS);
  seedFirstSend({ db, banker: priya, sequenceId, startedAt }, contactNamed(db, 'Yara Benedetti'));
  buildSequence(db, tom, TOM_PLAN);
}

/** The shared broker sequence (`seed-sequences.ts`), then each banker's own. */
export function seedAllSequences(
  db: DatabaseSync,
  manager: Actor,
  bankers: { priya: Actor; tom: Actor },
  brokerContactIds: string[],
): void {
  seedSequences(db, manager, bankers.priya, brokerContactIds);
  seedMySequences(db, bankers.priya, bankers.tom);
}
