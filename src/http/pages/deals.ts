import { rememberField } from '../list-defaults.ts';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { sightOf } from '../../auth/sight.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { applyCustomFilters } from '../../domain/custom-filters.ts';
import { percentText } from './deal-terms.ts';
import {
  daysInStage,
  filterByPace,
  listDeals,
  pipelineOptions,
  weightedCents,
} from './deal-data.ts';
import { configuredToday } from '../../dates.ts';
import {
  customFilterInputs,
  listColumnFields,
  listColumnHeaders,
  listColumnValues,
} from './custom-list.ts';
import type { DealFilters, DealListRow } from './deal-data.ts';
import {
  allPicked,
  bulkOwnerEnabled,
  bulkOwnerForm,
  bulkOwnerNotice,
  selectAllHeading,
} from './bulk-owner.ts';
import { DEAL_DEFAULT_SORT, DEAL_SORT, dealTotalsRow } from './deal-list-table.ts';
import { dealListColumns } from './deal-list-columns.ts';
import type { DealListColumns } from './deal-list-columns.ts';
import { columnChooser, columnsChosen } from './column-chooser.ts';
import { chosenCsvRows, columnTable } from './table.ts';
import { csvButton, listCard, pageHeader } from './layout-widgets.ts';
import { pageOf, pager, csvQuery } from './paging.ts';
import { readSort, sortRows } from './sorting.ts';
import { savedViewBar } from './saved-view-tabs.ts';
import { stageSelect } from './stage-select.ts';
import {
  checkboxField,
  filterActions,
  selectField,
  textField,
  userOptions,
  vocabOptions,
} from './widgets.ts';
import { PRODUCTS, PRODUCT_FAMILIES, labelOf } from '../../domain/vocab.ts';
import type { Option } from './widgets.ts';
import { configuredDateOf } from '../../dates.ts';
import { applyDrill, drillFields, drillFrom } from './deal-drill.ts';
import type { DrillRow } from './deal-drill.ts';

export { statusPill } from './deal-list-table.ts';

const STATUS_OPTIONS: Option[] = [
  ['open', 'Open'],
  ['won', 'Won'],
  ['lost', 'Lost'],
  ['all', 'All'],
];

const KIND_OPTIONS: Option[] = [
  ['relationship', 'Relationships'],
  ['referral', 'Referrals out'],
  ['all', 'Everything'],
];

const CLOSE_OPTIONS: Option[] = [
  ['month', 'This month'],
  ['quarter', 'This quarter'],
];

function wholeDays(value: string | null): number {
  const days = Number(value ?? '');
  return Number.isInteger(days) && days > 0 ? Math.min(days, 3650) : 0;
}

/** The product and family a list or report filters on, from `?product=` and `?family=`. */
export function productFiltersFrom(params: URLSearchParams): { product: string; family: string } {
  return { product: params.get('product') ?? '', family: params.get('family') ?? '' };
}

/** The value when it is one of `allowed`, else empty. */
function oneOf(value: string | null, allowed: string[]): string {
  return value !== null && allowed.includes(value) ? value : '';
}

export function filtersFrom(params: URLSearchParams): DealFilters {
  return {
    pipelineId: params.get('pipelineId') ?? '',
    ...productFiltersFrom(params),
    stageId: params.get('stageId') ?? '',
    owner: params.get('owner') ?? '',
    status: params.get('status') ?? 'open',
    text: (params.get('q') ?? '').trim(),
    stageDays: wholeDays(params.get('stageDays')),
    quietDays: wholeDays(params.get('quietDays')),
    attention: ['on', '1'].includes(params.get('attention') ?? ''),
    kind: ['relationship', 'referral', 'all'].includes(params.get('kind') ?? '')
      ? (params.get('kind') ?? '')
      : '',
    close: oneOf(params.get('close'), ['month', 'quarter']),
  };
}

/** Product and Product family pickers, shared by the deals list and the pipeline reports. */
export function productFilters(filters: { product?: string; family?: string }): SafeHtml {
  return html`${selectField('Product', 'product', vocabOptions(PRODUCTS), filters.product, 'All products')}
  ${selectField('Product family', 'family', vocabOptions(PRODUCT_FAMILIES), filters.family, 'All families')}`;
}

function ownerOptions(db: DatabaseSync): Option[] {
  return [['mine', 'Mine'], ['unassigned', 'Unassigned'], ...userOptions(db)];
}

function filterForm(
  db: DatabaseSync,
  actor: Actor,
  filters: DealFilters,
  params: URLSearchParams,
): SafeHtml {
  return html`<form class="filters" method="get" action="/deals">
    ${rememberField} ${textField('Search', 'q', filters.text, { max: 100 })}
    ${selectField('Show', 'kind', KIND_OPTIONS, filters.kind, 'Product deals')}
    ${selectField('Pipeline', 'pipelineId', pipelineOptions(db), filters.pipelineId, 'All pipelines')}
    ${productFilters(filters)} ${stageSelect(db, filters.stageId)}
    ${selectField('Owner', 'owner', ownerOptions(db), filters.owner, 'Anyone')}
    ${selectField('Status', 'status', STATUS_OPTIONS, filters.status)}
    ${selectField('Expected close', 'close', CLOSE_OPTIONS, filters.close, 'Any time')}
    ${params.get('terms') === '1' ? html`<input type="hidden" name="terms" value="1" />` : ''}
    ${textField('Days in stage at least', 'stageDays', filters.stageDays || '', { max: 4, type: 'number' })}
    ${textField('No activity for days', 'quietDays', filters.quietDays || '', { max: 4, type: 'number' })}
    ${checkboxField('Needs attention', 'attention', filters.attention)}
    ${drillFields(db, sightOf(db, actor), drillFrom(params), configuredToday())}
    ${customFilterInputs(db, 'deal', params)} ${filterActions()}
  </form>`;
}

function visibleDeals(db: DatabaseSync, actor: Actor, params: URLSearchParams, today: string) {
  const filters = filtersFrom(params);
  const listed = listDeals(db, filters, actor.id, sightOf(db, actor)) as DrillRow[];
  const drilled = applyDrill(db, listed, drillFrom(params), today);
  const found = applyCustomFilters(db, 'deal', params, filterByPace(drilled, filters, today));
  return sortRows(found, DEAL_SORT, readSort(params, DEAL_SORT, DEAL_DEFAULT_SORT));
}

/** Deal rows with a checkbox column for a manager's bulk "Set owner". */
function dealPickBox(deal: DealListRow, checked: boolean): SafeHtml {
  const ticked = checked ? html`checked` : '';
  return html`<td class="pick">
    <input
      type="checkbox"
      name="dealId"
      value="${deal.id}"
      aria-label="${`Select ${deal.name}`}"
      ${ticked}
    />
  </td>`;
}

function dealTable(
  actor: Actor,
  deals: DealListRow[],
  params: URLSearchParams,
  shown: DealListColumns['shown'],
): SafeHtml {
  const slice = pageOf(deals, params);
  const picking = bulkOwnerEnabled(actor);
  const ticked = allPicked(params);
  const pick = picking
    ? {
        cell: (deal: DealListRow) => dealPickBox(deal, ticked),
        heading: selectAllHeading('/deals', params),
      }
    : undefined;
  return html`${columnTable(shown, slice.rows, {
    emptyText: 'No deals match.',
    sort: { current: readSort(params, DEAL_SORT, DEAL_DEFAULT_SORT), params },
    pick,
    rowClass: 'deal-row',
    className: 'deal-rows',
    after: [dealTotalsRow(deals, picking, shown)],
  })}${pager(slice, params)}`;
}

export function dealsPage(db: DatabaseSync, actor: Actor, params: URLSearchParams): SafeHtml {
  const filters = filtersFrom(params);
  const today = configuredToday();
  const deals = visibleDeals(db, actor, params, today);
  const columns = dealListColumns(db, filters, params, today);
  const body = dealTable(actor, deals, params, columns.shown);
  const actions =
    actor.role === 'analyst'
      ? undefined
      : html`<a class="button primary" href="/deals/new">New deal</a>`;
  const handedOff = params.get('handedOff')
    ? html`<p class="notice" role="status">
        The deal was handed over. It now belongs to a team you cannot see.
      </p>`
    : '';
  const chooser = columnChooser('/deals', params, columns.offers, columns.keys);
  return layout(
    'Deals',
    html`${handedOff}${bulkOwnerNotice(db, actor, 'deals', params)}
    ${pageHeader('Deals', undefined, [csvButton(`/deals.csv${csvQuery(params)}`), html`${actions ?? ''}`])}
    ${savedViewBar(db, actor, 'deals', chooser)}
    ${listCard(bulkOwnerForm(db, actor, 'deals', body), filterForm(db, actor, filters, params))}`,
  );
}

const CSV_HEADERS = [
  'Deal',
  'Company',
  'Pipeline',
  'Stage',
  'Status',
  'Amount',
  'Owner',
  'Expected close',
  'Rate (%)',
  'Term (months)',
  'Amortization (months)',
  'Purpose',
  'Collateral',
  'Property address',
  'Next step',
  'Next step on',
  'Probability',
  'Weighted amount',
  'Days in stage',
  'Last activity',
  'Next task',
  'Next task due',
  'Product',
  'Product family',
];

function csvCents(cents: number | null): string | null {
  return cents === null ? null : (cents / 100).toFixed(2);
}

export function dealsCsvRows(
  db: DatabaseSync,
  actor: Actor,
  params: URLSearchParams,
): Array<Array<string | number | null>> {
  const today = configuredToday();
  const deals = visibleDeals(db, actor, params, today);
  if (columnsChosen('deals', params)) {
    const { shown } = dealListColumns(db, filtersFrom(params), params, today);
    return chosenCsvRows(shown, deals);
  }
  const columns = listColumnFields(db, 'deal');
  const columnTexts = listColumnValues(db, columns, true);
  const header = [...CSV_HEADERS, ...listColumnHeaders(columns)];
  const body = deals.map((deal) => [
    deal.name,
    deal.company_name,
    deal.pipeline_name,
    deal.stage_name,
    deal.status,
    deal.amount_cents === null ? null : (deal.amount_cents / 100).toFixed(2),
    deal.owner_name ?? 'Unassigned',
    deal.expected_close_on,
    percentText(deal.rate_bps),
    deal.term_months,
    deal.amortization_months,
    deal.purpose,
    deal.collateral,
    deal.property_address,
    deal.next_step,
    deal.next_step_on,
    (deal.probability_bps / 100).toFixed(2),
    csvCents(weightedCents(deal)),
    deal.status === 'open' ? daysInStage(deal, today) : null,
    deal.last_activity ? configuredDateOf(deal.last_activity) : null,
    deal.next_task_title,
    deal.next_task_due,
    labelOf(PRODUCTS, deal.product),
    deal.product_family ? labelOf(PRODUCT_FAMILIES, deal.product_family) : null,
    ...columnTexts(deal.id),
  ]);
  return [header, ...body];
}
