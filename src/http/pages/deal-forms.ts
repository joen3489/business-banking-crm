import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { sightOf, unitVisible } from '../../auth/sight.ts';
import { FORECAST_CATEGORIES, FORECAST_LABELS } from '../../domain/forecast.ts';
import { PRODUCTS } from '../../domain/vocab.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { dealPath } from '../paths.ts';
import { activeStages, pipelineOptions } from './deal-data.ts';
import type { DealDetail, StageInfo } from './deal-data.ts';
import { newRecordInputs } from './custom-details.ts';
import { nextStepInputs, termInputs } from './deal-terms.ts';
import { pageHeader, card } from './layout-widgets.ts';
import { relationshipFlag } from './prospect-flag.ts';
import { addDetails, breadcrumb, longDate } from './record-layout.ts';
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

/** Whether the actor may take manager-only actions on this deal: a manager, within their own line. */
function managesDeal(db: DatabaseSync, actor: Actor, deal: DealDetail): boolean {
  const { manages } = sightOf(db, actor);
  return isManager(actor) && (manages === 'all' || manages.includes(deal.unit_id));
}

/** People a new deal may be given to: its owner's team becomes its team, so only teams the actor sees. */
function ownerChoices(db: DatabaseSync, actor: Actor): Option[] {
  const sight = sightOf(db, actor);
  const units = db.prepare('SELECT id, unit_id FROM users').all() as {
    id: string;
    unit_id: string;
  }[];
  const allowed = new Set(
    units.filter((user) => unitVisible(sight, user.unit_id)).map((user) => user.id),
  );
  return userOptions(db).filter(([id]) => allowed.has(id));
}

function groupLabel(text: string): SafeHtml {
  return html`<h3>${text}</h3>`;
}

export function newDealPage(db: DatabaseSync, actor: Actor, companyId: string): SafeHtml {
  const pipelines = pipelineOptions(db);
  const form = postForm('/deals', 'Create deal', [
    selectField('Company', 'companyId', companyOptions(db), companyId, 'Choose a company'),
    selectField('Pipeline', 'pipelineId', pipelines, pipelines[0]?.[0] ?? ''),
    textField('Name (default: company and product)', 'name', '', { max: 200 }),
    selectField('Product', 'product', vocabOptions(PRODUCTS), 'term_loan'),
    moneyField('Requested amount', 'requestedAmountDollars', null),
    dateField('Expected close', 'expectedCloseOn'),
    selectField('Owner', 'ownerId', ownerChoices(db, actor), actor.id, 'Unassigned'),
    selectField('Primary contact', 'primaryContactId', contactOptions(db), '', 'None'),
    selectField('Referral source', 'referralSourceId', referralSourceOptions(db), '', 'None'),
    dateField('Referred on', 'referredOn'),
    ...nextStepInputs(),
    groupLabel('Loan terms'),
    ...termInputs(),
    ...newRecordInputs(db, 'deal'),
  ]);
  return layout(
    'New deal',
    html`${breadcrumb('Deals', '/deals', 'New deal')} ${pageHeader('New deal')}
    ${relationshipFlag(db, actor, companyId || null)} ${card('Deal', form)}`,
  );
}

function stageChoices(db: DatabaseSync, deal: DealDetail, skipCurrent: boolean): Option[] {
  return activeStages(db, deal.pipeline_id)
    .filter((stage) => stage.kind === 'open' && !(skipCurrent && stage.id === deal.stage_id))
    .map((stage) => [stage.id, stage.name] as const);
}

/** The open stage after the deal's current one, or undefined on the last open stage. */
function nextStage(db: DatabaseSync, deal: DealDetail): StageInfo | undefined {
  const open = activeStages(db, deal.pipeline_id).filter((stage) => stage.kind === 'open');
  const index = open.findIndex((stage) => stage.id === deal.stage_id);
  return open[index + 1];
}

function action(deal: DealDetail, verb: string): string {
  return dealPath(deal.id, `/${verb}`);
}

/** The forecast call a banker makes on an open deal. */
export function forecastOptions(): Option[] {
  return FORECAST_CATEGORIES.map((key) => [key, FORECAST_LABELS[key]] as const);
}

export function editForm(db: DatabaseSync, deal: DealDetail): SafeHtml {
  const open = deal.status === 'open';
  const fields = [
    textField('Name', 'name', deal.name, { required: true, max: 200 }),
    selectField('Product', 'product', vocabOptions(PRODUCTS, deal.product), deal.product),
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
    ...nextStepInputs(deal),
    groupLabel('Loan terms'),
    ...termInputs(deal),
    selectField('Forecast', 'forecastCategory', forecastOptions(), deal.forecast_category),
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
  if (managesDeal(db, actor, deal)) {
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

function hiddenStage(stageId: string): SafeHtml {
  return html`<input type="hidden" name="stageId" value="${stageId}" />`;
}

/** The jump-to-any-stage select, which starts on the deal's own stage. */
function otherStageForm(db: DatabaseSync, deal: DealDetail): SafeHtml {
  const body = postForm(
    action(deal, 'move'),
    'Move',
    [selectField('Stage', 'stageId', stageChoices(db, deal, false), deal.stage_id)],
    deal.version,
  );
  const formAction = action(deal, 'move');
  return addDetails({ id: 'other-stage', summary: 'Other stage', formAction, body });
}

function openDealActions(db: DatabaseSync, deal: DealDetail): SafeHtml {
  const next = nextStage(db, deal);
  const moveNext = next
    ? postForm(action(deal, 'move'), `Move to ${next.name}`, [hiddenStage(next.id)], deal.version, {
        variant: 'primary',
      })
    : '';
  const win = html`<a class="button ${next ? 'secondary' : 'primary'}" href="${action(deal, 'win')}"
    >Win</a
  >`;
  const lose = html`<a class="button secondary" href="${action(deal, 'lose')}">Lose</a>`;
  return html`${moveNext}${win}${lose}${otherStageForm(db, deal)}`;
}

function closedDealActions(db: DatabaseSync, actor: Actor, deal: DealDetail): SafeHtml {
  const outcome = deal.status === 'won' ? 'Won' : 'Lost';
  const when = deal.closed_on ? ` on ${longDate(deal.closed_on)}` : '';
  const headline = html`<span class="deal-outcome">${outcome}${when}</span>`;
  if (!managesDeal(db, actor, deal)) {
    return html`${headline}<span class="note">A manager can reopen this deal.</span>`;
  }
  const reopen = postForm(
    action(deal, 'reopen'),
    'Reopen',
    [selectField('Reopen at stage', 'stageId', stageChoices(db, deal, false), '')],
    deal.version,
  );
  return html`${headline}${reopen}`;
}

/** The action bar under a deal's summary: move, win, lose and jump on an open deal; the outcome and reopen on a closed one. */
export function stageActions(db: DatabaseSync, actor: Actor, deal: DealDetail): SafeHtml {
  const body =
    deal.status === 'open' ? openDealActions(db, deal) : closedDealActions(db, actor, deal);
  return html`<section class="card deal-actions" aria-label="Stage actions">${body}</section>`;
}
