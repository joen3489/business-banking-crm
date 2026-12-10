import { rememberField } from '../list-defaults.ts';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { sightOf } from '../../auth/sight.ts';
import { formatCents } from '../../money.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath, dealPath } from '../paths.ts';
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
  listColumnCells,
  listColumnFields,
  listColumnHeaders,
  listColumnValues,
} from './custom-list.ts';

import type { DealFilters, DealListRow } from './deal-data.ts';
import { csvButton, listCard, pageHeader, pill } from './layout-widgets.ts';
import type { Tone } from './layout-widgets.ts';
import { pageOf, pager, csvQuery } from './paging.ts';
import { recordIdentity, subline } from './record-layout.ts';
import {
  checkboxField,
  filterActions,
  stageOptions,
  selectField,
  table,
  textField,
  userOptions,
} from './widgets.ts';
import type { Option } from './widgets.ts';

const STATUS_OPTIONS: Option[] = [
  ['open', 'Open'],
  ['won', 'Won'],
  ['lost', 'Lost'],
  ['all', 'All'],
];

const STATUS_TONES: Record<string, Tone> = { open: 'info', won: 'good', lost: 'bad' };

export function statusPill(status: string): SafeHtml {
  const label = status.charAt(0).toUpperCase() + status.slice(1);
  return pill(label, STATUS_TONES[status] ?? 'neutral');
}

function wholeDays(value: string | null): number {
  const days = Number(value ?? '');
  return Number.isInteger(days) && days > 0 ? Math.min(days, 3650) : 0;
}

export function filtersFrom(params: URLSearchParams): DealFilters {
  return {
    pipelineId: params.get('pipelineId') ?? '',
    stageId: params.get('stageId') ?? '',
    owner: params.get('owner') ?? '',
    status: params.get('status') ?? 'open',
    text: (params.get('q') ?? '').trim(),
    stageDays: wholeDays(params.get('stageDays')),
    quietDays: wholeDays(params.get('quietDays')),
    attention: ['on', '1'].includes(params.get('attention') ?? ''),
  };
}

function ownerOptions(db: DatabaseSync): Option[] {
  return [['mine', 'Mine'], ['unassigned', 'Unassigned'], ...userOptions(db)];
}

function filterForm(db: DatabaseSync, filters: DealFilters, params: URLSearchParams): SafeHtml {
  return html`<form class="filters" method="get" action="/deals">
    ${rememberField} ${textField('Search', 'q', filters.text, { max: 100 })}
    ${selectField('Pipeline', 'pipelineId', pipelineOptions(db), filters.pipelineId, 'All pipelines')}
    ${selectField('Stage', 'stageId', stageOptions(db), filters.stageId, 'All stages')}
    ${selectField('Owner', 'owner', ownerOptions(db), filters.owner, 'Anyone')}
    ${selectField('Status', 'status', STATUS_OPTIONS, filters.status)}
    ${checkboxField('Show loan terms', 'terms', params.get('terms') === '1')}
    ${textField('Days in stage at least', 'stageDays', filters.stageDays || '', { max: 4, type: 'number' })}
    ${textField('No activity for days', 'quietDays', filters.quietDays || '', { max: 4, type: 'number' })}
    ${checkboxField('Needs attention', 'attention', filters.attention)}
    ${customFilterInputs(db, 'deal', params)} ${filterActions()}
  </form>`;
}

const TERM_HEADERS = ['Rate', 'Term', 'Next step', 'Next step on'];

/** The optional loan-terms columns of the list, in the same order as TERM_HEADERS. */
function termTexts(deal: DealListRow): string[] {
  const rate = deal.rate_bps === null ? '' : `${percentText(deal.rate_bps)}%`;
  const term = deal.term_months === null ? '' : `${deal.term_months} mo`;
  return [rate, term, deal.next_step ?? '', deal.next_step_on ?? ''];
}

function nextTaskText(deal: DealListRow): string {
  if (!deal.next_task_title) {
    return '';
  }
  return deal.next_task_due
    ? `${deal.next_task_title} (${deal.next_task_due})`
    : deal.next_task_title;
}

function probabilityText(bps: number): string {
  return `${(bps / 100).toFixed(bps % 100 === 0 ? 0 : 1)}%`;
}

function dealRowHtml(
  deal: DealListRow,
  extra: string[],
  today: string,
  withTerms: boolean,
): SafeHtml {
  return html`<tr>
    <td>${recordIdentity(dealPath(deal.id), deal.name)}</td>
    <td><a href="${companyPath(deal.company_id)}">${deal.company_name}</a></td>
    <td>${deal.stage_name}${subline(deal.pipeline_name)}</td>
    <td>${deal.amount_cents === null ? '' : formatCents(deal.amount_cents)}</td>
    <td>${deal.owner_name ?? 'Unassigned'}</td>
    <td>${deal.expected_close_on ?? ''}</td>
    <td>${probabilityText(deal.probability_bps)}</td>
    <td>${weightedCents(deal) === null ? '' : formatCents(weightedCents(deal) ?? 0)}</td>
    <td>${deal.status === 'open' ? daysInStage(deal, today) : ''}</td>
    <td>${deal.last_activity?.slice(0, 10) ?? ''}</td>
    <td>${nextTaskText(deal)}</td>
    <td>${statusPill(deal.status)}</td>
    ${withTerms ? listColumnCells(termTexts(deal)) : ''} ${listColumnCells(extra)}
  </tr>`;
}

export function totalCents(deals: DealListRow[]): number {
  return deals.reduce((sum, deal) => sum + (deal.amount_cents ?? 0), 0);
}

function visibleDeals(db: DatabaseSync, actor: Actor, params: URLSearchParams, today: string) {
  const filters = filtersFrom(params);
  const listed = listDeals(db, filters, actor.id, sightOf(db, actor));
  return applyCustomFilters(db, 'deal', params, filterByPace(listed, filters, today));
}

function totalWeighted(deals: DealListRow[]): number {
  return deals.reduce((sum, deal) => sum + (weightedCents(deal) ?? 0), 0);
}

export function dealsPage(db: DatabaseSync, actor: Actor, params: URLSearchParams): SafeHtml {
  const filters = filtersFrom(params);
  const today = configuredToday();
  const deals = visibleDeals(db, actor, params, today);
  const slice = pageOf(deals, params);
  const columns = listColumnFields(db, 'deal');
  const columnTexts = listColumnValues(db, columns);
  const withTerms = params.get('terms') === '1';
  const rows = slice.rows.map((deal) => dealRowHtml(deal, columnTexts(deal.id), today, withTerms));
  const totals = html`<tr class="total">
    <td><strong>Total (${deals.length})</strong></td>
    <td></td>
    <td></td>
    <td><strong>${formatCents(totalCents(deals))}</strong></td>
    <td></td>
    <td></td>
    <td></td>
    <td><strong>${formatCents(totalWeighted(deals))}</strong></td>
    <td></td>
    <td></td>
    <td></td>
    <td></td>
    ${withTerms ? TERM_HEADERS.map(() => html`<td></td>`) : ''}
    ${columns.map(() => html`<td></td>`)}
  </tr>`;
  const headers = [
    'Deal',
    'Company',
    'Stage',
    'Amount',
    'Owner',
    'Expected close',
    'Probability',
    'Weighted',
    'Days in stage',
    'Last activity',
    'Next task',
    'Status',
    ...(withTerms ? TERM_HEADERS : []),
    ...listColumnHeaders(columns),
  ];
  const canWrite = actor.role !== 'analyst';
  const actions = canWrite
    ? html`<a class="button primary" href="/deals/new">New deal</a>`
    : undefined;
  return layout(
    'Deals',
    html`${params.get('handedOff') ? html`<p class="notice" role="status">The deal was handed over. It now belongs to a team you cannot see.</p>` : ''}
    ${pageHeader('Deals', undefined, [csvButton(`/deals.csv${csvQuery(params)}`), html`${actions ?? ''}`])}
    ${listCard(
      html`${table(headers, deals.length ? [...rows, totals] : [], 'No deals match.', [4, 8])}${pager(slice, params)}`,
      filterForm(db, filters, params),
    )}`,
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
  const columns = listColumnFields(db, 'deal');
  const columnTexts = listColumnValues(db, columns);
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
    deal.last_activity?.slice(0, 10) ?? null,
    deal.next_task_title,
    deal.next_task_due,
    ...columnTexts(deal.id),
  ]);
  return [header, ...body];
}
