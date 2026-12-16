import type { DatabaseSync } from 'node:sqlite';
import { requiringStage } from './stage-rules.ts';

/**
 * Optional built-in deal fields a pipeline can hide from its deal forms and pages: key, label, and
 * the stage-rule keys that need the field on screen (a stage that requires one keeps it showing).
 */
export const HIDEABLE_DEAL_FIELDS: readonly (readonly [string, string, readonly string[]])[] = [
  ['referral_source', 'Referral source', ['referral_source']],
  ['requested_amount', 'Requested amount (new deal form)', []],
  [
    'loan_terms',
    'Loan terms',
    ['rate', 'term', 'amortization', 'purpose', 'collateral', 'property_address'],
  ],
  ['expected_close', 'Expected close', ['expected_close']],
  ['primary_contact', 'Primary contact', ['primary_contact']],
  ['next_step', 'Next step', ['next_step']],
];

/** Fields only product pipelines have: a relationship deal has no product, amount request or loan terms. */
const PRODUCT_ONLY_FIELDS = ['requested_amount', 'loan_terms'];

/** The hideable fields a pipeline of this kind offers. */
export function hideableFor(kind: string): typeof HIDEABLE_DEAL_FIELDS {
  return HIDEABLE_DEAL_FIELDS.filter(
    ([key]) => kind !== 'relationship' || !PRODUCT_ONLY_FIELDS.includes(key),
  );
}

export function isHideableField(key: string): boolean {
  return HIDEABLE_DEAL_FIELDS.some(([field]) => field === key);
}

/** The built-in fields a pipeline hides; empty when it hides none. */
export function hiddenDealFields(db: DatabaseSync, pipelineId: string): ReadonlySet<string> {
  const row = db.prepare('SELECT hidden_fields FROM pipelines WHERE id = ?').get(pipelineId) as
    { hidden_fields: string | null } | undefined;
  return new Set(row?.hidden_fields ? row.hidden_fields.split(',') : []);
}

/** "Expected close is required to enter Proposal (Commercial lending)…" for the first hidden field a stage needs. */
export function stageNeedsShown(
  db: DatabaseSync,
  pipelineId: string,
  hidden: readonly string[],
): string | undefined {
  for (const [key, label, requirements] of HIDEABLE_DEAL_FIELDS) {
    const stage = hidden.includes(key)
      ? requirements.map((rule) => requiringStage(db, rule, pipelineId)).find(Boolean)
      : undefined;
    if (stage) {
      return `${label} is required to enter ${stage}, so it cannot be hidden. Remove it from that stage's rules first.`;
    }
  }
  return undefined;
}
