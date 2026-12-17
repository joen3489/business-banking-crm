/**
 * Follow-through in the demo: starred records for Priya and Tom, a call Priya logged with Tom and
 * Marcus told about it, document request lists on two SBA deals, referrals out to other
 * departments, and promised relationships on two booked loans (Tallgrass's deposits fall short of
 * the promise, so the 90-day check opens a task once Tableau has synced), and one referral firm
 * with its people.
 */
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { runCommand } from '../commands/index.ts';
import type { DemoUserKey } from './seed-data.ts';
import { seedReferralFirm } from './seed-referral-firm.ts';

type Seeded = { companies: string[]; contacts: string[][] };
type People = Map<DemoUserKey, Actor>;

function exec(db: DatabaseSync, actor: Actor, command: string, input: object, version?: number) {
  const request = { command, idempotencyKey: randomUUID(), input, expectedVersion: version };
  return runCommand(db, actor, request) as { id: string; version: number };
}

function dealNamed(db: DatabaseSync, name: string): { id: string; version: number } {
  return db.prepare('SELECT id, version FROM deals WHERE name = ?').get(name) as {
    id: string;
    version: number;
  };
}

const companyNamed = (db: DatabaseSync, name: string) =>
  (db.prepare('SELECT id FROM companies WHERE legal_name = ?').get(name) as { id: string }).id;

function seedFavorites(db: DatabaseSync, people: People, seed: Seeded): void {
  const priya = people.get('priya') as Actor;
  const tom = people.get('tom') as Actor;
  const star = (actor: Actor, recordType: string, recordId: string) =>
    exec(db, actor, 'favorite.add', { recordType, recordId });
  star(priya, 'company', seed.companies[7] as string);
  star(priya, 'company', seed.companies[3] as string);
  star(priya, 'deal', dealNamed(db, 'Kestrel Auto Repair SBA 7(a)').id);
  star(priya, 'contact', seed.contacts[2]?.[0] as string);
  star(tom, 'deal', dealNamed(db, 'Gable and Finch Hardware SBA 504').id);
}

function seedNotices(db: DatabaseSync, people: People, seed: Seeded): void {
  const priya = people.get('priya') as Actor;
  const deal = dealNamed(db, 'Larkspur Dental Group Term loan');
  exec(db, priya, 'activity.log', {
    kind: 'call',
    subject: 'Larkspur wants to move the closing up two weeks',
    body: 'Dr. Ames asked whether we can close before the new chair arrives. Tom, can SBA help?',
    direction: 'outbound',
    companyId: seed.companies[2],
    dealId: deal.id,
    notifyUserIds: [(people.get('tom') as Actor).id, (people.get('marcus') as Actor).id],
  });
}

const KESTREL_ITEMS = ['Business tax returns, last 3 years', 'Personal financial statement'];

function seedRequests(db: DatabaseSync, people: People, today: string): void {
  const priya = people.get('priya') as Actor;
  const tom = people.get('tom') as Actor;
  const kestrel = dealNamed(db, 'Kestrel Auto Repair SBA 7(a)').id;
  exec(db, priya, 'dealRequest.add', {
    dealId: kestrel,
    labels: [...KESTREL_ITEMS, 'Year-to-date profit and loss and balance sheet'],
  });
  const first = db
    .prepare('SELECT id, version FROM deal_requests WHERE deal_id = ? AND label = ?')
    .get(kestrel, KESTREL_ITEMS[1]) as { id: string; version: number };
  exec(db, priya, 'dealRequest.receive', { id: first.id, receivedOn: today }, first.version);
  exec(db, tom, 'dealRequest.add', {
    dealId: dealNamed(db, 'Gable and Finch Hardware SBA 504').id,
    labels: ['Business tax returns, last 3 years', 'Purchase agreement or project cost breakdown'],
  });
}

function seedReferrals(db: DatabaseSync, people: People, seed: Seeded): void {
  const priya = people.get('priya') as Actor;
  const tom = people.get('tom') as Actor;
  exec(db, priya, 'referralOut.create', {
    companyId: seed.companies[0],
    product: 'referral_mortgage',
    contactId: seed.contacts[0]?.[0],
    referredTo: 'Hollis Grant, mortgage loan officer',
    notes: 'The owner is buying a house this spring.',
  });
  const wealth = exec(db, priya, 'referralOut.create', {
    companyId: seed.companies[2],
    product: 'referral_wealth',
    referredTo: 'Wealth management desk',
  });
  const accepted = db
    .prepare(
      `SELECT s.id FROM pipeline_stages s JOIN pipelines p ON p.id = s.pipeline_id
       WHERE p.key = 'referrals_out' AND s.key = 'accepted'`,
    )
    .get() as { id: string };
  exec(db, priya, 'deal.move', { id: wealth.id, stageId: accepted.id }, wealth.version);
  const insurance = exec(db, tom, 'referralOut.create', {
    companyId: companyNamed(db, 'Bluebell Childcare Centers'),
    product: 'referral_insurance',
    referredTo: 'Insurance agency partner',
  });
  const current = db.prepare('SELECT version FROM deals WHERE id = ?').get(insurance.id) as {
    version: number;
  };
  exec(db, tom, 'deal.win', { id: insurance.id }, current.version);
  // Sent an hour before they reached their stage, like every other demo deal with a past.
  db.exec(
    `UPDATE deals SET created_at = strftime('%Y-%m-%dT%H:%M:%fZ', stage_entered_at, '-1 hour')
     WHERE referred_to IS NOT NULL`,
  );
}

function seedPromises(db: DatabaseSync, people: People): void {
  const priya = people.get('priya') as Actor;
  const tallgrass = dealNamed(db, 'Tallgrass Farm Supply Equipment loan');
  exec(
    db,
    priya,
    'deal.setPromise',
    {
      id: tallgrass.id,
      expectedDepositsCents: 750_000_00,
      expectedTreasury: ['treasury_management', 'payroll_services'],
    },
    tallgrass.version,
  );
  const wren = dealNamed(db, 'Wren and Alder Architects Term loan');
  exec(
    db,
    priya,
    'deal.setPromise',
    { id: wren.id, expectedDepositsCents: 250_000_00, expectedTreasury: [] },
    wren.version,
  );
}

export function seedFollowThrough(
  db: DatabaseSync,
  people: People,
  seed: Seeded,
  today: string,
): void {
  seedFavorites(db, people, seed);
  seedNotices(db, people, seed);
  seedRequests(db, people, today);
  seedReferrals(db, people, seed);
  seedPromises(db, people);
  seedReferralFirm(db, people.get('priya') as Actor);
}
