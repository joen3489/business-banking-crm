/**
 * One referral firm in the demo with its people: Okafor and Lindqvist CPAs becomes a company with a
 * partner and a manager, and the referral source links to it, so its page lists the people to call.
 */
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { runCommand } from '../commands/index.ts';

function exec(db: DatabaseSync, actor: Actor, command: string, input: object, version?: number) {
  const request = { command, idempotencyKey: randomUUID(), input, expectedVersion: version };
  return runCommand(db, actor, request) as { id: string; version: number };
}

const FIRM = 'Okafor and Lindqvist CPAs';
const PEOPLE = [
  ['Adaeze', 'Okafor', 'Managing partner', '555-0190-1000'],
  ['Henrik', 'Lindqvist', 'Tax manager', '555-0190-2000'],
] as const;

export function seedReferralFirm(db: DatabaseSync, priya: Actor): void {
  const company = exec(db, priya, 'company.create', {
    legalName: FIRM,
    industry: 'Accounting services',
    city: 'Columbus',
    state: 'OH',
  });
  for (const [firstName, lastName, title, phone] of PEOPLE) {
    exec(db, priya, 'contact.create', {
      firstName,
      lastName,
      title,
      email: `${firstName.toLowerCase()}.${lastName.toLowerCase()}@okafor-lindqvist.test`,
      phone,
      companyId: company.id,
      role: 'officer',
    });
  }
  const source = db
    .prepare('SELECT id, kind, name, owner_id, notes, version FROM referral_sources WHERE name = ?')
    .get(FIRM) as {
    id: string;
    kind: string;
    name: string;
    owner_id: string | null;
    version: number;
  };
  exec(
    db,
    priya,
    'referralSource.update',
    {
      id: source.id,
      kind: source.kind,
      name: source.name,
      companyId: company.id,
      ownerId: source.owner_id,
    },
    source.version,
  );
}
