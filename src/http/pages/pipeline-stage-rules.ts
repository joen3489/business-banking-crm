import type { DatabaseSync } from 'node:sqlite';
import { customFields, productNames } from '../../domain/custom-fields.ts';
import {
  PRODUCT_ONLY_FIELDS,
  REQUIRABLE_FIELDS,
  requirementLabel,
  storedRules,
} from '../../domain/stage-rules.ts';
import { PRODUCTS } from '../../domain/vocab.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { addDetails } from './record-layout.ts';
import { postForm, selectField, textAreaField, textField, vocabOptions } from './widgets.ts';
import type { Option } from './widgets.ts';

/** The stage columns the rules read and the Edit form fills. */
export type StageRuleView = {
  id: string;
  name: string;
  kind: string;
  built_in: number;
  stuck_after_days: number | null;
  guidance: string | null;
  pipeline_kind?: string;
};

/** Requirements sit on stages a deal moves into: later open stages and Won. */
export function takesRequirements(stage: StageRuleView): boolean {
  return stage.kind === 'won' || (stage.kind === 'open' && !stage.built_in);
}

/** The Edit form's stage rule inputs: days before stuck and the guidance line. */
export function stageRuleFields(stage: StageRuleView): SafeHtml[] {
  if (stage.kind !== 'open') {
    return [];
  }
  return [
    textField(
      'Stuck after (days; blank: 21 quiet or 30 in stage)',
      'stuckAfterDays',
      stage.stuck_after_days ?? '',
      {
        max: 3,
        inputmode: 'numeric',
      },
    ),
    textAreaField('Guidance for bankers', 'guidance', stage.guidance ?? '', 500),
  ];
}

/**
 * Deal fields the stage does not already require: the built-in ones, then active custom fields. A
 * relationship pipeline's stage leaves out what only a product deal holds.
 */
function fieldOptions(db: DatabaseSync, stageId: string, relationship: boolean): Option[] {
  const taken = new Set(storedRules(db, [stageId]).map((rule) => rule.field));
  const custom = customFields(db, 'deal')
    .filter((field) => !relationship || !field.products)
    .map((field) => [`custom:${field.id}`, field.label] as const);
  const builtIn = REQUIRABLE_FIELDS.filter(
    ([key]) => !relationship || !PRODUCT_ONLY_FIELDS.includes(key),
  ).map(([key, label]) => [key, label] as const);
  return [...builtIn, ...custom].filter(([key]) => !taken.has(key));
}

function productLimit(relationship: boolean): SafeHtml {
  return relationship
    ? html``
    : selectField(
        'Only for products (none chosen: all)',
        'products',
        vocabOptions(PRODUCTS),
        [],
        undefined,
        true,
      );
}

/** One line per requirement with its product limit and a Remove button. */
function ruleItems(db: DatabaseSync, stageId: string): SafeHtml[] {
  return storedRules(db, [stageId]).map((rule) => {
    const label = requirementLabel(db, rule.field) ?? 'An archived field (not asked)';
    const only = rule.products ? ` (${productNames(rule.products)} only)` : '';
    const remove = `/admin/pipelines/rules/${encodeURIComponent(rule.id)}/remove`;
    return html`<li>
      ${label}${only} ${postForm(remove, 'Remove', [], rule.version, { small: true })}
    </li>`;
  });
}

/** What a stage requires before a deal enters it, with the form to add a requirement. */
export function requirementsBlock(db: DatabaseSync, stage: StageRuleView): SafeHtml | '' {
  if (!takesRequirements(stage)) {
    return '';
  }
  const action = `/admin/pipelines/stages/${encodeURIComponent(stage.id)}/rules`;
  const relationship = stage.pipeline_kind === 'relationship';
  const items = ruleItems(db, stage.id);
  return addDetails({
    id: `rules-${stage.id}`,
    summary: `Required to enter (${items.length})`,
    formAction: action,
    body: html`${
      items.length
        ? html`<ul>
            ${items}
          </ul>`
        : ''
    }
    ${postForm(action, 'Require', [
      selectField('Field', 'field', fieldOptions(db, stage.id, relationship), ''),
      productLimit(relationship),
    ])}`,
  });
}

/** "Requires Expected close, Rate · Stuck after 10 days": the stage's rules at a glance. */
export function ruleSummary(db: DatabaseSync, stage: StageRuleView): string {
  const labels = storedRules(db, [stage.id]).flatMap((rule) => {
    const label = requirementLabel(db, rule.field);
    return label ? [label] : [];
  });
  const parts = [
    labels.length ? `Requires ${labels.join(', ')}` : '',
    stage.stuck_after_days ? `Stuck after ${stage.stuck_after_days} days` : '',
  ];
  return parts.filter(Boolean).join(' · ');
}
