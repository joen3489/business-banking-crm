import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { configuredToday } from '../../dates.ts';
import { LOST_REASONS, PRODUCTS } from '../../domain/vocab.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { dealPath } from '../paths.ts';
import { activeStages, pipelineOptions } from './deal-data.ts';
import type { DealDetail } from './deal-data.ts';
import { pageHeader, card } from './layout-widgets.ts';
import { addDetails, breadcrumb } from './record-layout.ts';
import {
  companyOptions,
  contactOptions,
  dateField,
  moneyField,
  postForm,
  referralSourceOptions,
  selectField,
  textField,
  userOptions,
  vocabOptions,
} from './widgets.ts';
import type { Option } from './widgets.ts';

export const isManager = (actor: Actor): boolean =>
  actor.role === 'admin' || actor.role === 'manager';

export function newDealPage(db: DatabaseSync, actor: Actor, companyId: string): SafeHtml {
  const pipelines = pipelineOptions(db);
  const form = postForm('/deals', 'Create deal', [
    selectField('Company', 'companyId', companyOptions(db), companyId, 'Choose a company'),
    selectField('Pipeline', 'pipelineId', pipelines, pipelines[0]?.[0] ?? ''),
    textField('Name (default: company and product)', 'name', '', { max: 200 }),
    selectField('Product', 'product', vocabOptions(PRODUCTS), 'term_loan'),
    moneyField('Requested amount', 'requestedAmountDollars', null),
    dateField('Expected close', 'expectedCloseOn'),
    selectField('Owner', 'ownerId', userOptions(db), actor.id, 'Unassigned'),
    selectField('Primary contact', 'primaryContactId', contactOptions(db), '', 'None'),
    selectField('Referral source', 'referralSourceId', referralSourceOptions(db), '', 'None'),
    dateField('Referred on', 'referredOn'),
  ]);
  return layout(
    'New deal',
    html`${breadcrumb('Deals', '/deals', 'New deal')} ${pageHeader('New deal')}
    ${card('Deal', form)}`,
  );
}

function stageChoices(db: DatabaseSync, deal: DealDetail, skipCurrent: boolean): Option[] {
  return activeStages(db, deal.pipeline_id)
    .filter((stage) => stage.kind === 'open' && !(skipCurrent && stage.id === deal.stage_id))
    .map((stage) => [stage.id, stage.name] as const);
}

/** The open stage after the deal's current one, which is the usual next move. */
function nextStageId(db: DatabaseSync, deal: DealDetail): string {
  const open = activeStages(db, deal.pipeline_id).filter((stage) => stage.kind === 'open');
  const index = open.findIndex((stage) => stage.id === deal.stage_id);
  return open[index + 1]?.id ?? '';
}

function action(deal: DealDetail, verb: string): string {
  return dealPath(deal.id, `/${verb}`);
}

export function editForm(db: DatabaseSync, deal: DealDetail): SafeHtml {
  const open = deal.status === 'open';
  const fields = [
    textField('Name', 'name', deal.name, { required: true, max: 200 }),
    selectField('Product', 'product', vocabOptions(PRODUCTS), deal.product),
    moneyField('Amount', 'amountDollars', deal.amount_cents),
    dateField('Expected close', 'expectedCloseOn', deal.expected_close_on),
    selectField(
      'Primary contact',
      'primaryContactId',
      contactOptions(db),
      deal.primary_contact_id ?? '',
      'None',
    ),
    selectField(
      'Referral source',
      'referralSourceId',
      referralSourceOptions(db),
      deal.referral_source_id ?? '',
      'None',
    ),
    dateField('Referred on', 'referredOn', deal.referred_on),
  ];
  // A closed deal keeps its amount; reopen it to change the expected amount.
  const kept = deal.amount_cents === null ? '' : (deal.amount_cents / 100).toFixed(2);
  const frozen = html`<input type="hidden" name="amountDollars" value="${kept}" />`;
  const shown = open ? fields : fields.map((field, index) => (index === 2 ? frozen : field));
  return addDetails({
    id: 'edit',
    summary: 'Edit details',
    formAction: action(deal, 'update'),
    body: postForm(action(deal, 'update'), 'Save', shown, deal.version),
  });
}

export function ownerForm(db: DatabaseSync, actor: Actor, deal: DealDetail): SafeHtml {
  if (isManager(actor)) {
    return postForm(
      action(deal, 'owner'),
      'Set owner',
      [selectField('Owner', 'ownerId', userOptions(db), deal.owner_id ?? '', 'Unassigned')],
      deal.version,
    );
  }
  if (deal.owner_id === null) {
    const hidden = html`<input type="hidden" name="ownerId" value="${actor.id}" />`;
    return postForm(action(deal, 'owner'), 'Take this deal', [hidden], deal.version);
  }
  return html`<p class="note">A manager can reassign this deal.</p>`;
}

function closeForms(deal: DealDetail): SafeHtml[] {
  const win = postForm(
    action(deal, 'win'),
    'Win',
    [
      moneyField('Closed amount', 'closedAmountDollars', deal.amount_cents),
      dateField('Closed on', 'closedOn', configuredToday()),
    ],
    deal.version,
  );
  const lose = postForm(
    action(deal, 'lose'),
    'Mark lost',
    [
      selectField('Reason', 'lostReason', vocabOptions(LOST_REASONS), '', 'Choose a reason'),
      textField('Detail', 'lostDetail', '', { max: 500 }),
      dateField('Closed on', 'closedOn', configuredToday()),
    ],
    deal.version,
  );
  return [
    addDetails({ id: 'win', summary: 'Win', formAction: action(deal, 'win'), body: win }),
    addDetails({ id: 'lose', summary: 'Lose', formAction: action(deal, 'lose'), body: lose }),
  ];
}

/** Move, win and lose on an open deal; reopen on a closed one (managers). */
export function stageActions(db: DatabaseSync, actor: Actor, deal: DealDetail): SafeHtml {
  if (deal.status === 'open') {
    const move = postForm(
      action(deal, 'move'),
      'Move',
      [
        selectField(
          'Move to stage',
          'stageId',
          stageChoices(db, deal, true),
          nextStageId(db, deal),
        ),
      ],
      deal.version,
    );
    return html`${move} ${closeForms(deal)}`;
  }
  if (!isManager(actor)) {
    return html`<p class="note">A manager can reopen this deal.</p>`;
  }
  const reopen = postForm(
    action(deal, 'reopen'),
    'Reopen',
    [selectField('Reopen at stage', 'stageId', stageChoices(db, deal, false), '')],
    deal.version,
  );
  return reopen;
}
