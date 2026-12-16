import type { DatabaseSync } from 'node:sqlite';
import { productRows } from '../../domain/products.ts';
import { COMPANY_ROLES, DEAL_ROLES, ENTITY_TYPES } from '../../domain/vocab.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { unloggedField } from './contacts.ts';
import { createAnywayField } from './directory-widgets.ts';
import { pipelineOptions } from './deal-data.ts';
import { card, pageHeader } from './layout-widgets.ts';
import { breadcrumb, cancelLink } from './record-layout.ts';
import {
  FieldHtml,
  companyOptions,
  contactOptions,
  dateField,
  moneyField,
  postForm,
  referralSourceOptions,
  selectField,
  textField,
  vocabOptions,
} from './widgets.ts';
import type { Option } from './widgets.ts';

export const RELATIONSHIP_ACTION = '/relationships';

/** What the form starts with when it is opened from a row of the not-logged mail list. */
export type RelationshipPrefill = {
  secondFirstName?: string;
  secondLastName?: string;
  secondEmail?: string;
  dealName?: string;
  /** The list row to remove once the relationship is saved. */
  unloggedId?: string;
};

function companyFields(db: DatabaseSync): SafeHtml[] {
  return [
    selectField('Existing company', 'companyId', companyOptions(db), '', 'A new company'),
    textField('New company legal name', 'companyLegalName', '', { max: 200 }),
    selectField('Entity type', 'companyEntityType', vocabOptions(ENTITY_TYPES), '', 'Not set'),
    textField('Website', 'companyWebsite', '', { max: 200 }),
    textField('Phone', 'companyPhone', '', { max: 40 }),
    ...createAnywayField(RELATIONSHIP_ACTION),
  ];
}

/** Fields for one person: pick a contact or type a new one, and their roles. */
function personFields(
  db: DatabaseSync,
  prefix: string,
  defaults: { dealRole: string; companyRole: string },
  values: Record<string, string | undefined> = {},
): SafeHtml[] {
  const text = (label: string, name: string, max = 80) =>
    textField(label, `${prefix}${name}`, values[name] ?? '', { max });
  return [
    selectField('Existing contact', `${prefix}ContactId`, contactOptions(db), '', 'A new person'),
    text('First name', 'FirstName'),
    text('Last name', 'LastName'),
    text('Title', 'Title', 120),
    text('Email', 'Email', 200),
    text('Phone', 'Phone', 40),
    selectField(
      'Role at the company',
      `${prefix}CompanyRole`,
      vocabOptions(COMPANY_ROLES),
      defaults.companyRole,
      'Not set',
    ),
    selectField(
      'Role on the deal',
      `${prefix}DealRole`,
      vocabOptions(DEAL_ROLES),
      defaults.dealRole,
    ),
  ];
}

/** Every active product, named with its pipeline; deal.create refuses one from another pipeline. */
function productChoices(db: DatabaseSync): Option[] {
  return productRows(db)
    .filter((row) => !row.archived_at)
    .map((row) => [row.key, `${row.label} (${row.pipeline_name})`] as const);
}

function dealFields(db: DatabaseSync, prefill: RelationshipPrefill): SafeHtml[] {
  const pipelines = pipelineOptions(db);
  // A deal name suggested from a subject starts a deal in the first pipeline; clear it to skip the deal.
  const pipeline = prefill.dealName ? (pipelines[0]?.[0] ?? '') : '';
  return [
    selectField('Pipeline', 'dealPipelineId', pipelines, pipeline, 'No deal yet'),
    textField('Deal name (default: company and product)', 'dealName', prefill.dealName ?? '', {
      max: 200,
    }),
    selectField(
      'Product (needed when the pipeline has more than one)',
      'dealProduct',
      productChoices(db),
      '',
      'Choose a product',
    ),
    moneyField('Requested amount', 'dealRequestedAmountDollars', null),
    dateField('Expected close', 'dealExpectedCloseOn'),
    selectField('Referral source', 'referralSourceId', referralSourceOptions(db), '', 'None'),
  ];
}

/** A group of fields that redraws every field in it with what a failed post submitted. */
export function fieldset(legend: string, note: string, fields: SafeHtml[]): SafeHtml {
  const draw = (posted?: URLSearchParams) => {
    const shown = fields.map((field) =>
      posted && field instanceof FieldHtml ? field.redraw(posted) : field,
    );
    return html`<fieldset class="relationship-part">
      <legend>${legend}</legend>
      <p class="muted">${note}</p>
      ${shown}
    </fieldset>`;
  };
  return new FieldHtml(legend, legend, draw);
}

/** One form for the company, its people and the first deal. */
export function newRelationshipPage(db: DatabaseSync, prefill: RelationshipPrefill = {}): SafeHtml {
  const fields = [
    fieldset(
      'Company',
      'Pick one that exists, or leave it blank and name a new one.',
      companyFields(db),
    ),
    fieldset(
      'Main contact',
      "The person you work with. They become the deal's primary contact.",
      personFields(db, 'primary', { dealRole: 'decision_maker', companyRole: 'owner' }),
    ),
    fieldset(
      'Second person (optional)',
      "For example a guarantor, or the CPA who referred you. A referrer, or someone who already works at another company, never joins this company; a referral source's contact becomes the deal's referral source.",
      personFields(
        db,
        'second',
        { dealRole: 'guarantor', companyRole: '' },
        {
          FirstName: prefill.secondFirstName,
          LastName: prefill.secondLastName,
          Email: prefill.secondEmail,
        },
      ),
    ),
    fieldset(
      'Deal (optional)',
      'Choose a pipeline to open a deal now. A referral source needs a deal.',
      dealFields(db, prefill),
    ),
    ...unloggedField(prefill.unloggedId),
  ];
  const form = postForm(RELATIONSHIP_ACTION, 'Create relationship', fields, undefined, {
    grid: true,
    extraButton: cancelLink('/companies'),
  });
  return layout(
    'New relationship',
    html`${breadcrumb('Companies', '/companies', 'New relationship')}
    ${pageHeader('New relationship')} ${card('Company, people and deal', form)}`,
  );
}
