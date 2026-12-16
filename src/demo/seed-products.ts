/**
 * Deals on the non-lending pipelines (deposits and treasury, cards and merchant services), so the
 * Pipeline report, boards and forecast show the whole relationship. Amounts carry their product's
 * meaning: deposits are the expected balance, treasury the annual fees, cards the annual volume.
 * Saltmarsh Seafood Co (company 7) holds four open deals in four families: its line of credit from
 * `SEED_DEALS`, plus operating deposits, cash management and a business credit card.
 */
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { runCommand } from '../commands/index.ts';
import type { DemoUserKey } from './seed-data.ts';

type ProductDeal = {
  company: number;
  pipeline: 'deposits' | 'cards';
  product: string;
  /** Dollars: a balance, annual fees or annual volume, as the product says. */
  dollars: number;
  /** A stage key of the pipeline, or `won`. */
  stage: string;
  closeInDays: number;
  owner: Extract<DemoUserKey, 'priya' | 'tom'>;
};

function productDeal(
  company: number,
  product: string,
  dollars: number,
  stage: string,
  closeInDays: number,
  owner: ProductDeal['owner'],
): ProductDeal {
  const cards = product === 'business_credit_card' || product === 'merchant_processing';
  return {
    company,
    pipeline: cards ? 'cards' : 'deposits',
    product,
    dollars,
    stage,
    closeInDays,
    owner,
  };
}

/** Open deals spread across every open stage and both bankers, and a few won ones. */
export const PRODUCT_DEALS: readonly ProductDeal[] = [
  productDeal(7, 'deposits', 850_000, 'proposal', 21, 'priya'),
  productDeal(7, 'treasury_management', 18_000, 'discovery', 35, 'priya'),
  productDeal(7, 'business_credit_card', 240_000, 'lead', 45, 'priya'),
  productDeal(9, 'savings_money_market', 400_000, 'onboarding', 7, 'priya'),
  productDeal(8, 'payroll_services', 9_600, 'lead', 60, 'priya'),
  productDeal(12, 'certificates_of_deposit', 1_200_000, 'discovery', 30, 'priya'),
  productDeal(11, 'merchant_processing', 1_800_000, 'proposal', 25, 'priya'),
  productDeal(14, 'deposits', 2_300_000, 'discovery', 40, 'tom'),
  productDeal(16, 'treasury_management', 32_000, 'proposal', 18, 'tom'),
  productDeal(17, 'deposits', 3_100_000, 'onboarding', 10, 'tom'),
  productDeal(18, 'business_credit_card', 360_000, 'discovery', 28, 'tom'),
  productDeal(19, 'merchant_processing', 950_000, 'onboarding', 12, 'tom'),
  productDeal(20, 'deposits', 650_000, 'won', -40, 'tom'),
  productDeal(23, 'treasury_management', 14_400, 'won', -20, 'priya'),
  productDeal(15, 'business_credit_card', 300_000, 'won', -60, 'priya'),
];

type Directory = { companies: string[]; contacts: string[][]; deals: string[] };

function exec(db: DatabaseSync, actor: Actor, command: string, input: object, version?: number) {
  const request = { command, idempotencyKey: randomUUID(), input, expectedVersion: version };
  return runCommand(db, actor, request) as { id: string };
}

function stagesOf(db: DatabaseSync, key: string) {
  const pipeline = db.prepare('SELECT id FROM pipelines WHERE key = ?').get(key) as { id: string };
  const stages = db
    .prepare('SELECT id, key FROM pipeline_stages WHERE pipeline_id = ?')
    .all(pipeline.id) as { id: string; key: string }[];
  return { id: pipeline.id, stages: new Map(stages.map((stage) => [stage.key, stage.id])) };
}

function addDays(iso: string, days: number): string {
  const date = new Date(`${iso}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** Creates each product deal as its banker and moves or wins it; ids are added to `seed.deals`. */
export function seedProductDeals(
  db: DatabaseSync,
  people: Map<DemoUserKey, Actor>,
  today: string,
  seed: Directory,
): void {
  const pipelines = { deposits: stagesOf(db, 'deposits'), cards: stagesOf(db, 'cards') };
  for (const entry of PRODUCT_DEALS) {
    const actor = people.get(entry.owner) as Actor;
    const pipeline = pipelines[entry.pipeline];
    const closeOn = addDays(today, entry.closeInDays);
    const created = exec(db, actor, 'deal.create', {
      companyId: seed.companies[entry.company],
      pipelineId: pipeline.id,
      product: entry.product,
      requestedAmountCents: entry.dollars * 100,
      expectedCloseOn: closeOn,
      primaryContactId: seed.contacts[entry.company]?.[0],
    });
    seed.deals.push(created.id);
    if (entry.stage === 'won') {
      exec(db, actor, 'deal.win', { id: created.id, closedOn: closeOn }, 1);
    } else if (entry.stage !== 'lead') {
      exec(
        db,
        actor,
        'deal.move',
        { id: created.id, stageId: pipeline.stages.get(entry.stage) },
        1,
      );
    }
  }
}

/** Company, relationship stage key, estimated size in dollars (0 for none) and banker. */
const RELATIONSHIPS: readonly [number, string, number, ProductDeal['owner']][] = [
  // Saltmarsh Seafood Co: on the Relationships pipeline and its four product pipelines.
  [7, 'proposing', 4_500_000, 'priya'],
  [9, 'discovery', 1_500_000, 'priya'],
  [11, 'contacted', 0, 'priya'],
  [12, 'target', 0, 'priya'],
  [14, 'discovery', 3_000_000, 'tom'],
  [17, 'proposing', 5_000_000, 'tom'],
];

/** Puts a few demo companies on the Relationships pipeline, after their product deals exist. */
export function seedRelationshipDeals(
  db: DatabaseSync,
  people: Map<DemoUserKey, Actor>,
  seed: Directory,
): void {
  const pipeline = stagesOf(db, 'relationships');
  for (const [company, stage, dollars, owner] of RELATIONSHIPS) {
    const actor = people.get(owner) as Actor;
    const started = exec(db, actor, 'deal.startRelationship', {
      companyId: seed.companies[company],
      pipelineId: pipeline.id,
      estimatedSizeCents: dollars ? dollars * 100 : null,
    });
    seed.deals.push(started.id);
    if (stage !== 'target') {
      exec(db, actor, 'deal.move', { id: started.id, stageId: pipeline.stages.get(stage) }, 1);
    }
  }
}
