import type { DatabaseSync } from 'node:sqlite';
import { SIGHT_CHECKED } from '../auth/scope.ts';
import { customFieldById, customValues } from './custom-fields.ts';

/** The deal as the stage rules read it: its own fields, its company's, and the custom fields it holds. */
export type RuleDeal = {
  product: string;
  amount_cents: number | null;
  expected_close_on: string | null;
  primary_contact_id: string | null;
  referral_source_id: string | null;
  next_step: string | null;
  rate_bps: number | null;
  term_months: number | null;
  amortization_months: number | null;
  purpose: string | null;
  collateral: string | null;
  property_address: string | null;
  naics_code: string | null;
  entity_type: string | null;
  /** Ids of the custom fields that hold a value. */
  held: ReadonlySet<string>;
};

/** One requirement as stored: a built-in key or `custom:<field id>`, and the products it is limited to. */
export type StageRule = { field: string; products: string | null; label: string };

/** Built-in deal fields a stage may require: key, label and the column holding the value. */
export const REQUIRABLE_FIELDS: readonly (readonly [string, string, keyof RuleDeal])[] = [
  ['amount', 'Amount', 'amount_cents'],
  ['expected_close', 'Expected close', 'expected_close_on'],
  ['primary_contact', 'Primary contact', 'primary_contact_id'],
  ['referral_source', 'Referral source', 'referral_source_id'],
  ['next_step', 'Next step', 'next_step'],
  ['rate', 'Rate', 'rate_bps'],
  ['term', 'Term', 'term_months'],
  ['amortization', 'Amortization', 'amortization_months'],
  ['purpose', 'Purpose', 'purpose'],
  ['collateral', 'Collateral', 'collateral'],
  ['property_address', 'Property address', 'property_address'],
  ['company_naics', 'Company NAICS code', 'naics_code'],
  ['company_entity_type', 'Company type', 'entity_type'],
];

/** Fields only a product deal holds; a relationship pipeline's stages cannot require them. */
export const PRODUCT_ONLY_FIELDS: readonly string[] = [
  'rate',
  'term',
  'amortization',
  'purpose',
  'collateral',
  'property_address',
];

const CUSTOM_PREFIX = 'custom:';

export function isBuiltInRequirement(field: string): boolean {
  return REQUIRABLE_FIELDS.some(([key]) => key === field);
}

function customFieldIdOf(field: string): string | null {
  return field.startsWith(CUSTOM_PREFIX) ? field.slice(CUSTOM_PREFIX.length) : null;
}

function appliesTo(rule: StageRule, product: string): boolean {
  return rule.products === null || rule.products.split(',').includes(product);
}

function isFilled(deal: RuleDeal, field: string): boolean {
  const customId = customFieldIdOf(field);
  if (customId !== null) {
    return deal.held.has(customId);
  }
  const column = REQUIRABLE_FIELDS.find(([key]) => key === field)?.[2];
  const value = column ? deal[column] : null;
  return value !== null && value !== undefined && String(value).trim() !== '';
}

/** The labels of the rules that apply to the deal's product and that it leaves empty, in rule order. */
export function missingForStage(deal: RuleDeal, rules: readonly StageRule[]): string[] {
  const missing = rules
    .filter((rule) => appliesTo(rule, deal.product) && !isFilled(deal, rule.field))
    .map((rule) => rule.label);
  return [...new Set(missing)];
}

/** What a requirement is called: a built-in label, or the custom field's label (null when archived or gone). */
export function requirementLabel(db: DatabaseSync, field: string): string | null {
  const customId = customFieldIdOf(field);
  if (customId === null) {
    return REQUIRABLE_FIELDS.find(([key]) => key === field)?.[1] ?? null;
  }
  const custom = customFieldById(db, customId);
  return custom && custom.object === 'deal' && !custom.archived_at ? custom.label : null;
}

export type StoredRule = {
  id: string;
  stage_id: string;
  field: string;
  products: string | null;
  version: number;
};

/** The stored requirements of some stages, oldest first. */
export function storedRules(db: DatabaseSync, stageIds: readonly string[]): StoredRule[] {
  if (stageIds.length === 0) {
    return [];
  }
  const marks = stageIds.map(() => '?').join(', ');
  return db
    .prepare(
      `SELECT id, stage_id, field, products, version FROM stage_requirements
       WHERE stage_id IN (${marks}) ORDER BY rowid`,
    )
    .all(...stageIds) as StoredRule[];
}

/** The requirements of some stages, labelled; a rule on an archived custom field no longer applies. */
export function rulesOfStages(db: DatabaseSync, stageIds: readonly string[]): StageRule[] {
  return storedRules(db, stageIds).flatMap((rule) => {
    const label = requirementLabel(db, rule.field);
    return label === null ? [] : [{ field: rule.field, products: rule.products, label }];
  });
}

/** A deal as the rules read it. The caller has already checked the deal is visible. */
export function ruleDealOf(db: DatabaseSync, dealId: string): RuleDeal | undefined {
  const row = db
    .prepare(
      `SELECT ${SIGHT_CHECKED} d.product, d.amount_cents, d.expected_close_on, d.primary_contact_id,
              d.referral_source_id, d.next_step, d.rate_bps, d.term_months, d.amortization_months,
              d.purpose, d.collateral, d.property_address, c.naics_code, c.entity_type
       FROM deals d JOIN companies c ON c.id = d.company_id WHERE d.id = ?`,
    )
    .get(dealId) as Omit<RuleDeal, 'held'> | undefined;
  return row && { ...row, held: new Set(customValues(db, 'deal', dealId).keys()) };
}

type StagePlace = { id: string; position: number; kind: string };

/**
 * The stages a deal passes on its way from `fromStageId` to `toStageId`, the target included: every
 * active open stage after the current one, up to the target, and the target itself (won included).
 */
export function stagesPassed(
  db: DatabaseSync,
  pipelineId: string,
  fromStageId: string,
  toStageId: string,
): string[] {
  const stages = db
    .prepare(
      `SELECT id, position, kind FROM pipeline_stages
       WHERE pipeline_id = ? AND (archived = 0 OR id = ?) ORDER BY position, id`,
    )
    .all(pipelineId, toStageId) as StagePlace[];
  const from = stages.find((stage) => stage.id === fromStageId);
  const target = stages.find((stage) => stage.id === toStageId);
  if (!from || !target) {
    return [];
  }
  const between = stages.filter(
    (stage) =>
      stage.kind === 'open' && stage.position > from.position && stage.position < target.position,
  );
  return target.position > from.position || target.kind === 'won'
    ? [...between.map((stage) => stage.id), target.id]
    : [];
}

/** The labels a deal lacks to reach `toStageId` from where it is; empty when nothing is missing. */
export function missingToReach(
  db: DatabaseSync,
  deal: { id: string; pipeline_id: string; stage_id: string },
  toStageId: string,
): string[] {
  const passed = stagesPassed(db, deal.pipeline_id, deal.stage_id, toStageId);
  const ruleDeal = passed.length ? ruleDealOf(db, deal.id) : undefined;
  return ruleDeal ? missingForStage(ruleDeal, rulesOfStages(db, passed)) : [];
}

/** What a deal lacks of its current stage's own requirements (an import can land it there without them). */
export function missingInStage(db: DatabaseSync, dealId: string, stageId: string): string[] {
  const rules = rulesOfStages(db, [stageId]);
  const deal = rules.length ? ruleDealOf(db, dealId) : undefined;
  return deal ? missingForStage(deal, rules) : [];
}

/** Whether any stage requires anything, so reports can skip the per-deal check. */
export function anyStageRules(db: DatabaseSync): boolean {
  return db.prepare('SELECT 1 FROM stage_requirements LIMIT 1').get() !== undefined;
}

/**
 * The first active stage, as "Stage (Pipeline)", whose rules require `field`; optionally only in
 * one pipeline. Undefined when no stage requires it.
 */
export function requiringStage(
  db: DatabaseSync,
  field: string,
  pipelineId?: string,
): string | undefined {
  const row = db
    .prepare(
      `SELECT s.name AS stage, p.name AS pipeline FROM stage_requirements r
       JOIN pipeline_stages s ON s.id = r.stage_id JOIN pipelines p ON p.id = s.pipeline_id
       WHERE r.field = ? AND s.archived = 0 AND (? IS NULL OR p.id = ?)
       ORDER BY p.position, s.position LIMIT 1`,
    )
    .get(field, pipelineId ?? null, pipelineId ?? null) as
    { stage: string; pipeline: string } | undefined;
  return row && `${row.stage} (${row.pipeline})`;
}
