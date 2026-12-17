/**
 * Relationship coverage in the demo: tiers on some companies (so Priya's Today has relationships
 * due for a touch), a relationship team on Saltmarsh Seafood Co and on another company, a second
 * relationship on Saltmarsh with a product deal added from it and a person on both relationships,
 * and the Tableau deposit and loan columns mapped to product families for the holdings grid.
 */
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { runCommand } from '../commands/index.ts';
import type { DemoUserKey } from './seed-data.ts';

type Seeded = { companies: string[]; contacts: string[][]; deals: string[] };

function exec(db: DatabaseSync, actor: Actor, command: string, input: object, version?: number) {
  const request = { command, idempotencyKey: randomUUID(), input, expectedVersion: version };
  return runCommand(db, actor, request) as { id: string; version: number };
}

const versionOf = (db: DatabaseSync, id: string) =>
  (db.prepare('SELECT version FROM companies WHERE id = ?').get(id) as { version: number }).version;

/** Company index, tier. Several of Priya's and Tom's companies, A for the largest. */
const TIERS: readonly [number, string][] = [
  [0, 'a'],
  [1, 'b'],
  [2, 'c'],
  [7, 'a'],
  [9, 'a'],
  [11, 'b'],
  [12, 'c'],
  [14, 'a'],
  [17, 'b'],
];

/** Company index, team member, role. */
const TEAM: readonly [number, DemoUserKey, string][] = [
  [7, 'tom', 'secondary_banker'],
  [7, 'marcus', 'treasury_officer'],
  [7, 'lena', 'credit_analyst'],
  [14, 'priya', 'secondary_banker'],
  [9, 'tom', 'branch_contact'],
];

/** Tableau column (by label) to the product family it shows the client holds. */
const HOLDINGS: readonly [string, string][] = [
  ['Total deposits', 'deposits'],
  ['Total loans', 'conventional_lending'],
];

function seedTiers(db: DatabaseSync, actor: Actor, seed: Seeded): void {
  for (const [company, tier] of TIERS) {
    const id = seed.companies[company] as string;
    exec(db, actor, 'company.setTier', { id, tier }, versionOf(db, id));
  }
}

function seedTeam(db: DatabaseSync, people: Map<DemoUserKey, Actor>, seed: Seeded): void {
  const priya = people.get('priya') as Actor;
  for (const [company, key, role] of TEAM) {
    const userId = (people.get(key) as Actor).id;
    exec(db, priya, 'companyTeam.add', { companyId: seed.companies[company], userId, role });
  }
}

function seedHoldings(db: DatabaseSync, admin: Actor): void {
  for (const [label, family] of HOLDINGS) {
    const column = db
      .prepare('SELECT feed_id, column_key FROM tableau_columns WHERE label = ?')
      .get(label) as { feed_id: string; column_key: string } | undefined;
    if (column) {
      exec(db, admin, 'holdingColumn.map', {
        feedId: column.feed_id,
        columnKey: column.column_key,
        family,
      });
    }
  }
}

/** Saltmarsh's second relationship, a payroll deal added from it, and its owner on both. */
function seedSecondRelationship(db: DatabaseSync, tom: Actor, seed: Seeded): void {
  const companyId = seed.companies[7] as string;
  const second = exec(db, tom, 'deal.startRelationship', {
    companyId,
    name: 'Saltmarsh Seafood treasury and payroll',
    estimatedSizeCents: 60_000_00,
  });
  seed.deals.push(second.id);
  const deposits = db.prepare("SELECT id FROM pipelines WHERE key = 'deposits'").get() as {
    id: string;
  };
  const payroll = exec(db, tom, 'deal.create', {
    companyId,
    pipelineId: deposits.id,
    product: 'payroll_services',
    requestedAmountCents: 7_200_00,
    relationshipDealId: second.id,
  });
  seed.deals.push(payroll.id);
  const first = db
    .prepare(
      `SELECT d.id FROM deals d JOIN pipelines p ON p.id = d.pipeline_id
       WHERE d.company_id = ? AND p.kind = 'relationship' AND d.id <> ?`,
    )
    .get(companyId, second.id) as { id: string };
  const ownerContact = seed.contacts[7]?.[0] as string;
  for (const dealId of [first.id, second.id]) {
    exec(db, tom, 'dealContact.add', { dealId, contactId: ownerContact, role: 'decision_maker' });
  }
}

export function seedCoverage(
  db: DatabaseSync,
  people: Map<DemoUserKey, Actor>,
  seed: Seeded,
): void {
  const admin = people.get('dana') as Actor;
  seedTiers(db, people.get('priya') as Actor, seed);
  seedTeam(db, people, seed);
  seedHoldings(db, admin);
  seedSecondRelationship(db, people.get('tom') as Actor, seed);
}
