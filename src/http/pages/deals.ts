import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { sightOf } from '../../auth/sight.ts';
import { formatCents } from '../../money.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath, dealPath } from '../paths.ts';
import { applyCustomFilters } from '../../domain/custom-filters.ts';
import { listDeals, pipelineOptions } from './deal-data.ts';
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

export function filtersFrom(params: URLSearchParams): DealFilters {
  return {
    pipelineId: params.get('pipelineId') ?? '',
    stageId: params.get('stageId') ?? '',
    owner: params.get('owner') ?? '',
    status: params.get('status') ?? 'open',
    text: (params.get('q') ?? '').trim(),
  };
}

function ownerOptions(db: DatabaseSync): Option[] {
  return [['mine', 'Mine'], ['unassigned', 'Unassigned'], ...userOptions(db)];
}

function filterForm(db: DatabaseSync, filters: DealFilters, params: URLSearchParams): SafeHtml {
  return html`<form class="filters" method="get" action="/deals">
    ${textField('Search', 'q', filters.text, { max: 100 })}
    ${selectField('Pipeline', 'pipelineId', pipelineOptions(db), filters.pipelineId, 'All pipelines')}
    ${selectField('Stage', 'stageId', stageOptions(db), filters.stageId, 'All stages')}
    ${selectField('Owner', 'owner', ownerOptions(db), filters.owner, 'Anyone')}
    ${selectField('Status', 'status', STATUS_OPTIONS, filters.status)}
    ${customFilterInputs(db, 'deal', params)} ${filterActions()}
  </form>`;
}

function dealRowHtml(deal: DealListRow, extra: string[]): SafeHtml {
  return html`<tr>
    <td>${recordIdentity(dealPath(deal.id), deal.name)}</td>
    <td><a href="${companyPath(deal.company_id)}">${deal.company_name}</a></td>
    <td>${deal.stage_name}${subline(deal.pipeline_name)}</td>
    <td>${deal.amount_cents === null ? '' : formatCents(deal.amount_cents)}</td>
    <td>${deal.owner_name ?? 'Unassigned'}</td>
    <td>${deal.expected_close_on ?? ''}</td>
    <td>${statusPill(deal.status)}</td>
    ${listColumnCells(extra)}
  </tr>`;
}

export function totalCents(deals: DealListRow[]): number {
  return deals.reduce((sum, deal) => sum + (deal.amount_cents ?? 0), 0);
}

export function dealsPage(db: DatabaseSync, actor: Actor, params: URLSearchParams): SafeHtml {
  const filters = filtersFrom(params);
  const deals = applyCustomFilters(
    db,
    'deal',
    params,
    listDeals(db, filters, actor.id, sightOf(db, actor)),
  );
  const slice = pageOf(deals, params);
  const columns = listColumnFields(db, 'deal');
  const columnTexts = listColumnValues(db, columns);
  const rows = slice.rows.map((deal) => dealRowHtml(deal, columnTexts(deal.id)));
  const totals = html`<tr class="total">
    <td><strong>Total (${deals.length})</strong></td>
    <td></td>
    <td></td>
    <td><strong>${formatCents(totalCents(deals))}</strong></td>
    <td></td>
    <td></td>
    <td></td>
    ${columns.map(() => html`<td></td>`)}
  </tr>`;
  const headers = [
    'Deal',
    'Company',
    'Stage',
    'Amount',
    'Owner',
    'Expected close',
    'Status',
    ...listColumnHeaders(columns),
  ];
  const canWrite = actor.role !== 'analyst';
  const actions = canWrite
    ? html`<a class="button primary" href="/deals/new">New deal</a>`
    : undefined;
  return layout(
    'Deals',
    html`${pageHeader('Deals', undefined, [csvButton(`/deals.csv${csvQuery(params)}`), html`${actions ?? ''}`])}
    ${listCard(
      html`${table(headers, deals.length ? [...rows, totals] : [], 'No deals match.', [4])}${pager(slice, params)}`,
      filterForm(db, filters, params),
    )}`,
  );
}

export function dealsCsvRows(
  db: DatabaseSync,
  actor: Actor,
  params: URLSearchParams,
): Array<Array<string | number | null>> {
  const deals = applyCustomFilters(
    db,
    'deal',
    params,
    listDeals(db, filtersFrom(params), actor.id, sightOf(db, actor)),
  );
  const columns = listColumnFields(db, 'deal');
  const columnTexts = listColumnValues(db, columns);
  const header = [
    'Deal',
    'Company',
    'Pipeline',
    'Stage',
    'Status',
    'Amount',
    'Owner',
    'Expected close',
    ...listColumnHeaders(columns),
  ];
  const body = deals.map((deal) => [
    deal.name,
    deal.company_name,
    deal.pipeline_name,
    deal.stage_name,
    deal.status,
    deal.amount_cents === null ? null : (deal.amount_cents / 100).toFixed(2),
    deal.owner_name ?? 'Unassigned',
    deal.expected_close_on,
    ...columnTexts(deal.id),
  ]);
  return [header, ...body];
}
