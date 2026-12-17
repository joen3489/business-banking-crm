import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { sightOf } from '../../auth/sight.ts';
import { FORECAST_CATEGORIES, FORECAST_LABELS } from '../../domain/forecast.ts';
import { hiddenDealFields } from '../../domain/hidden-fields.ts';
import { amountLabelOf, isLendingProduct } from '../../domain/products.ts';
import { html, layout, registerSavedNotice } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath, dealPath } from '../paths.ts';
import { activeStages, pipelineOptions } from './deal-data.ts';
import type { DealDetail, StageInfo } from './deal-data.ts';
import { newRecordInputs } from './custom-details.ts';
import {
  amountNote,
  chosenPipelineProduct,
  productRefreshButton,
  productSelect,
} from './deal-product.ts';
import { loanTermsFold, nextStepInputs, termInputs } from './deal-terms.ts';
import { pageHeader, card } from './layout-widgets.ts';
import { relationshipFlag } from './prospect-flag.ts';
import { glossary } from './terms.ts';
import { seenUserOptionsFor } from './user-pickers.ts';
import { moreActions, openFormLink, stageMeter, actionBar } from './record-bar.ts';
import { addDetails, breadcrumb, cancelLink } from './record-layout.ts';
import { dateTag } from './when.ts';
import {
  companyOptions,
  contactOptions,
  dateField,
  moneyField,
  postForm,
  referralSourceOptions,
  selectField,
  textField,
} from './widgets.ts';
import type { Option } from './widgets.ts';

export const isManager = (actor: Actor): boolean =>
  actor.role === 'admin' || actor.role === 'manager';

/** Whether the actor may take manager-only actions on this deal: a manager, within their own line. */
function managesDeal(db: DatabaseSync, actor: Actor, deal: DealDetail): boolean {
  const { manages } = sightOf(db, actor);
  return isManager(actor) && (manages === 'all' || manages.includes(deal.unit_id));
}

function groupLabel(text: string): SafeHtml {
  return html`<h3>${text}</h3>`;
}

/** Start renewal deal names the maturing loan; the deal then counts as a renewal. */
function renewalInput(params: URLSearchParams): SafeHtml {
  const loanId = params.get('renewsLoanId');
  return loanId ? html`<input type="hidden" name="renewsLoanId" value="${loanId}" />` : html``;
}

type Asked = (name: string) => string;
type Shows = (key: string) => boolean;

/** The new-deal amount and expected close, unless the pipeline hides them. */
function amountInputs(db: DatabaseSync, product: string, asked: Asked, shows: Shows): SafeHtml[] {
  const amount = textField(
    amountLabelOf(db, product),
    'requestedAmountDollars',
    asked('requestedAmountDollars'),
    {
      max: 20,
      inputmode: 'decimal',
    },
  );
  return [
    ...(shows('requested_amount') ? [amount, amountNote(db, product)] : []),
    shows('expected_close')
      ? dateField('Expected close', 'expectedCloseOn', asked('expectedCloseOn'))
      : html``,
  ];
}

/** The new-deal contact, referral and next step, unless the pipeline hides them. */
function contactInputs(db: DatabaseSync, asked: Asked, shows: Shows): SafeHtml[] {
  const contact = selectField(
    'Primary contact',
    'primaryContactId',
    contactOptions(db),
    asked('primaryContactId'),
    'None',
  );
  return [
    ...(shows('primary_contact') ? [contact] : []),
    ...(shows('referral_source') ? newReferralInputs(db, asked) : []),
    ...(shows('next_step') ? nextStepInputs() : []),
  ];
}

registerSavedNotice(
  'productdeal',
  () => html`<p class="notice" role="status">Saved. Product deal added to this relationship.</p>`,
);

/** The relationship a new product deal is added from (`?relationshipDealId=`), when well formed. */
export function relationshipIdOf(value: string | null): string | null {
  return value && /^[0-9a-f-]{36}$/.test(value) ? value : null;
}

/** Start renewal deal names the maturing loan; a relationship's Add a product deal names itself. */
function carriedInputs(params: URLSearchParams): SafeHtml {
  const relationshipId = relationshipIdOf(params.get('relationshipDealId'));
  const link = relationshipId
    ? html`<input type="hidden" name="relationshipDealId" value="${relationshipId}" />`
    : html``;
  return html`${renewalInput(params)}${link}`;
}

/** Cancel goes back to the relationship a product deal was being added from, else to Deals. */
function cancelPath(params: URLSearchParams): string {
  const relationshipId = relationshipIdOf(params.get('relationshipDealId'));
  return relationshipId ? dealPath(relationshipId) : '/deals';
}

/** The new-deal page; `?companyId=` picks the company, `?name=&product=&requestedAmountDollars=&expectedCloseOn=&renewsLoanId=` fill the form. */
export function newDealPage(db: DatabaseSync, actor: Actor, params: URLSearchParams): SafeHtml {
  const companyId = params.get('companyId') ?? '';
  const asked = (name: string) => params.get(name) ?? '';
  const { pipelineId, product } = chosenPipelineProduct(db, params);
  const hidden = hiddenDealFields(db, pipelineId);
  const shows = (key: string) => !hidden.has(key);
  const lending = isLendingProduct(db, product) && shows('loan_terms');
  // A redraw for another pipeline keeps what was already chosen.
  const owner = params.has('ownerId') ? asked('ownerId') : actor.id;
  const fields = [
    selectField(
      'Company (required)',
      'companyId',
      companyOptions(db),
      companyId,
      'Choose a company',
    ),
    selectField('Pipeline (required)', 'pipelineId', pipelineOptions(db, 'product'), pipelineId),
    productSelect(db, pipelineId, product, 'Product (required)'),
    productRefreshButton('/deals/new'),
    textField('Name (default: company and product)', 'name', asked('name'), { max: 200 }),
    ...amountInputs(db, product, asked, shows),
    selectField('Owner', 'ownerId', seenUserOptionsFor(db, actor), owner, 'Unassigned'),
    ...contactInputs(db, asked, shows),
    lending ? loanTermsFold(termInputs()) : html``,
    ...newRecordInputs(db, 'deal', { product, pipelineId }),
  ];
  const form = postForm('/deals', 'Create deal', [...fields, carriedInputs(params)], undefined, {
    grid: true,
    extraButton: cancelLink(cancelPath(params)),
  });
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

/** Loan terms are for lending products; a deal that already holds terms keeps showing them. */
function showsTerms(db: DatabaseSync, deal: DealDetail): boolean {
  const held = [deal.rate_bps, deal.term_months, deal.amortization_months, deal.purpose];
  return isLendingProduct(db, deal.product) || held.some((value) => value !== null && value !== '');
}

/** A relationship deal has no product, and its amount is the estimated relationship size. */
function productAndAmount(db: DatabaseSync, deal: DealDetail): SafeHtml[] {
  if (deal.pipeline_kind === 'relationship') {
    return [
      html`<input type="hidden" name="product" value="" />`,
      moneyField('Estimated relationship size', 'amountDollars', deal.relationship_size_cents),
    ];
  }
  return [
    productSelect(db, deal.pipeline_id, deal.product),
    moneyField(amountLabelOf(db, deal.product), 'amountDollars', deal.amount_cents),
  ];
}

function newReferralInputs(db: DatabaseSync, asked: Asked): SafeHtml[] {
  return [
    selectField(
      'Referral source',
      'referralSourceId',
      referralSourceOptions(db),
      asked('referralSourceId'),
      'None',
    ),
    dateField('Referred on', 'referredOn', asked('referredOn')),
  ];
}

/** A field the deal's pipeline hides keeps its stored value through the form. */
function keepValue(name: string, value: string | null): SafeHtml {
  return html`<input type="hidden" name="${name}" value="${value ?? ''}" />`;
}

/** The edit form's contact and referral inputs, or hidden inputs keeping them when the pipeline hides them. */
function linkInputs(db: DatabaseSync, deal: DealDetail, hidden: ReadonlySet<string>): SafeHtml[] {
  const contact = hidden.has('primary_contact')
    ? keepValue('primaryContactId', deal.primary_contact_id)
    : selectField(
        'Primary contact',
        'primaryContactId',
        contactOptions(db),
        deal.primary_contact_id ?? '',
        'None',
      );
  const referral = hidden.has('referral_source')
    ? [
        keepValue('referralSourceId', deal.referral_source_id),
        keepValue('referredOn', deal.referred_on),
      ]
    : newReferralInputs(db, (name) =>
        name === 'referredOn' ? (deal.referred_on ?? '') : (deal.referral_source_id ?? ''),
      );
  return [contact, ...referral];
}

export function editForm(db: DatabaseSync, deal: DealDetail): SafeHtml {
  const open = deal.status === 'open';
  const relationship = deal.pipeline_kind === 'relationship';
  const hidden = hiddenDealFields(db, deal.pipeline_id);
  // A relationship deal has no product, so no loan terms.
  const terms = !relationship && showsTerms(db, deal) && !hidden.has('loan_terms');
  const fields = [
    textField('Name', 'name', deal.name, { required: true, max: 200 }),
    ...productAndAmount(db, deal),
    hidden.has('expected_close')
      ? keepValue('expectedCloseOn', deal.expected_close_on)
      : dateField('Expected close', 'expectedCloseOn', deal.expected_close_on),
    ...linkInputs(db, deal, hidden),
    // Left out, the next step and loan terms keep their stored values.
    ...(hidden.has('next_step') ? [] : nextStepInputs(deal)),
    ...(terms ? [groupLabel('Loan terms'), ...termInputs(deal)] : []),
    selectField('Forecast', 'forecastCategory', forecastOptions(), deal.forecast_category),
    glossary(['commit', 'bestCase', 'pipeline', 'omitted']),
  ];
  // A closed deal keeps its amount; reopen it to change the expected amount.
  const kept = deal.amount_cents === null ? '' : (deal.amount_cents / 100).toFixed(2);
  const frozen = html`<input type="hidden" name="amountDollars" value="${kept}" />`;
  const shown =
    open || relationship ? fields : fields.map((field, index) => (index === 2 ? frozen : field));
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
      [
        selectField(
          'Owner',
          'ownerId',
          seenUserOptionsFor(db, actor),
          deal.owner_id ?? '',
          'Unassigned',
        ),
      ],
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

function nextStageForm(db: DatabaseSync, deal: DealDetail): SafeHtml | '' {
  const next = nextStage(db, deal);
  if (!next) {
    return '';
  }
  return postForm(action(deal, 'move'), 'Next stage ›', [hiddenStage(next.id)], deal.version, {
    variant: 'primary',
    small: true,
    ariaLabel: `Move to ${next.name}`,
  });
}

/** Win, Lose and the jump-to-any-stage select: the less common moves, folded under "More". */
function moreStageActions(db: DatabaseSync, deal: DealDetail): SafeHtml {
  const lastStage = nextStage(db, deal) === undefined;
  const winClass = lastStage ? 'button small primary' : 'button small';
  const win = html`<a class="${winClass}" href="${action(deal, 'win')}">Win</a>`;
  const lose = html`<a class="button small" href="${action(deal, 'lose')}">Lose</a>`;
  return moreActions(html`${win}${lose}${otherStageForm(db, deal)}`);
}

function closedDealActions(db: DatabaseSync, actor: Actor, deal: DealDetail): SafeHtml {
  const outcome = deal.status === 'won' ? 'Won' : 'Lost';
  const when = deal.closed_on ? html` on ${dateTag(deal.closed_on)}` : '';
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
  return html`${headline}${moreActions(reopen)}`;
}

/** "Underwriting (stage 4 of 6)" as a meter among the pipeline's open stages. */
function meterOf(db: DatabaseSync, deal: DealDetail): SafeHtml {
  const open = activeStages(db, deal.pipeline_id).filter((stage) => stage.kind === 'open');
  const index = Math.max(
    0,
    open.findIndex((stage) => stage.id === deal.stage_id),
  );
  return stageMeter(
    open.map((stage) => stage.name),
    index,
  );
}

/**
 * The bar under a deal's title: the stage meter and "Next stage ›", then the things a banker does
 * from a deal all day (log a call, add a task, email, prep). Win, Lose and the other-stage jump sit
 * under "More"; a closed deal shows its outcome, and managers get Reopen there.
 */
export function dealBar(
  db: DatabaseSync,
  actor: Actor,
  deal: DealDetail,
  email: SafeHtml | undefined,
): SafeHtml {
  const base = dealPath(deal.id);
  const writer = actor.role !== 'analyst';
  const open = deal.status === 'open';
  const prep = html`<a
    class="button small"
    href="${companyPath(deal.company_id, '/prep')}"
    aria-label="Meeting prep"
    >Prep</a
  >`;
  const first = open ? meterOf(db, deal) : closedDealActions(db, actor, deal);
  return actionBar('Deal actions', [
    first,
    writer && open ? nextStageForm(db, deal) : '',
    writer ? openFormLink(base, 'log-call', 'Log a call') : '',
    writer ? openFormLink(base, 'add-task', 'Add task') : '',
    email ?? '',
    prep,
    writer
      ? html`<a class="button small" href="/meetings/after?deal=${deal.id}">After the meeting</a>`
      : '',
    writer && open ? moreStageActions(db, deal) : '',
  ]);
}
