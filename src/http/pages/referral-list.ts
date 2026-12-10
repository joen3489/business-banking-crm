import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { sightOf } from '../../auth/sight.ts';
import { configuredToday } from '../../dates.ts';
import { REFERRAL_KINDS, labelOf } from '../../domain/vocab.ts';
import { formatCents } from '../../money.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import type { RouteResult } from '../router.ts';
import { referralSourcePath } from '../paths.ts';
import { NO_METRICS, listSources, metricsBySource, windowStart } from './referral-data.ts';
import type { Metrics, SourceRow } from './referral-data.ts';
import {
  customFilterInputs,
  listColumnCells,
  listColumnFields,
  listColumnHeaders,
  listColumnValues,
} from './custom-list.ts';
import { applyCustomFilters } from '../../domain/custom-filters.ts';
import { csvButton, listCard, pageHeader, pill } from './layout-widgets.ts';
import { pageOf, pager, csvQuery } from './paging.ts';
import { recordIdentity } from './record-layout.ts';
import {
  csvResult,
  filterActions,
  selectField,
  table,
  userOptions,
  vocabOptions,
} from './widgets.ts';
import type { Option } from './widgets.ts';

type Filters = { kind: string; owner: string; active: string; sort: string };
export type SourceWithMetrics = SourceRow & { metrics: Metrics };

const ACTIVE_OPTIONS: Option[] = [
  ['yes', 'Active'],
  ['no', 'Inactive'],
  ['all', 'All'],
];
const SORT_OPTIONS: Option[] = [
  ['name', 'Name'],
  ['won', 'Won amount'],
];

function filtersFrom(params: URLSearchParams): Filters {
  const active = params.get('active') ?? 'yes';
  return {
    kind: params.get('kind') ?? '',
    owner: params.get('owner') ?? '',
    active: ACTIVE_OPTIONS.some(([value]) => value === active) ? active : 'yes',
    sort: params.get('sort') === 'won' ? 'won' : 'name',
  };
}

function matches(source: SourceRow, filters: Filters, actor: Actor): boolean {
  const owner = filters.owner === 'mine' ? actor.id : filters.owner;
  const ownerMatch =
    !owner || (owner === 'unassigned' ? source.owner_id === null : source.owner_id === owner);
  const activeMatch =
    filters.active === 'all' || Boolean(source.active) === (filters.active === 'yes');
  return ownerMatch && activeMatch && (!filters.kind || source.kind === filters.kind);
}

/** The sources a list request asks for, with their last-12-month figures. */
export function sourcesFor(
  db: DatabaseSync,
  actor: Actor,
  params: URLSearchParams,
): SourceWithMetrics[] {
  const filters = filtersFrom(params);
  const sight = sightOf(db, actor);
  const metrics = metricsBySource(db, sight, windowStart(configuredToday()));
  const found = listSources(db).filter((source) => matches(source, filters, actor));
  const rows = applyCustomFilters(db, 'referral_source', params, found).map((source) => ({
    ...source,
    metrics: metrics.get(source.id) ?? NO_METRICS,
  }));
  if (filters.sort === 'won') {
    rows.sort((left, right) => right.metrics.wonCents - left.metrics.wonCents);
  }
  return rows;
}

function sourceRow(source: SourceWithMetrics, extra: string[]): SafeHtml {
  const { metrics } = source;
  return html`<tr>
    <td>${recordIdentity(referralSourcePath(source.id), source.name)}</td>
    <td>${labelOf(REFERRAL_KINDS, source.kind)}</td>
    <td>${source.linked_name ?? ''}</td>
    <td>${source.owner_name ?? 'Unassigned'}</td>
    <td>${source.active ? 'Yes' : pill('Inactive', 'warn')}</td>
    <td>${metrics.referred}</td>
    <td>${metrics.won}</td>
    <td>${formatCents(metrics.wonCents)}</td>
    <td>${metrics.loans}</td>
    <td>${formatCents(metrics.loanCents)}</td>
    ${listColumnCells(extra)}
  </tr>`;
}

function filterForm(db: DatabaseSync, filters: Filters, params: URLSearchParams): SafeHtml {
  const owners: Option[] = [['mine', 'Mine'], ['unassigned', 'Unassigned'], ...userOptions(db)];
  return html`<form class="filters" method="get" action="/referral-sources">
    ${selectField('Kind', 'kind', vocabOptions(REFERRAL_KINDS), filters.kind, 'All kinds')}
    ${selectField('Owner', 'owner', owners, filters.owner, 'Everyone')}
    ${selectField('Show', 'active', ACTIVE_OPTIONS, filters.active)}
    ${selectField('Sort by', 'sort', SORT_OPTIONS, filters.sort)}
    ${customFilterInputs(db, 'referral_source', params)} ${filterActions()}
  </form>`;
}

const HEADERS = [
  'Source',
  'Kind',
  'Linked to',
  'Owner',
  'Active',
  'Referred (12 mo)',
  'Won (12 mo)',
  'Won amount (12 mo)',
  'Loans booked (12 mo)',
  'Loan amount (12 mo)',
];

export function referralSourcesPage(
  db: DatabaseSync,
  actor: Actor,
  url: URL,
  canWrite: boolean,
): SafeHtml {
  const sources = sourcesFor(db, actor, url.searchParams);
  const csv = csvButton(`/referral-sources.csv${csvQuery(url.searchParams)}`);
  const slice = pageOf(sources, url.searchParams);
  const add = canWrite
    ? html`<a class="button primary" href="/referral-sources/new">New source</a>`
    : '';
  const columns = listColumnFields(db, 'referral_source');
  const columnTexts = listColumnValues(db, columns);
  const rows = slice.rows.map((source) => sourceRow(source, columnTexts(source.id)));
  return layout(
    'Referral sources',
    html`${pageHeader('Referral sources', undefined, [csv, html`${add}`])}
    ${listCard(
      html`${table([...HEADERS, ...listColumnHeaders(columns)], rows, 'No referral sources match.', [6, 7, 8, 9, 10])}${pager(slice, url.searchParams)}`,
      filterForm(db, filtersFrom(url.searchParams), url.searchParams),
    )}`,
  );
}

function dollars(cents: number): string {
  return (cents / 100).toFixed(2);
}

export function referralSourcesCsv(db: DatabaseSync, actor: Actor, url: URL): RouteResult {
  const header = [
    'Source',
    'Kind',
    'Linked to',
    'Owner',
    'Active',
    'Deals referred',
    'Deals won',
    'Won amount',
    'Loans booked',
    'Loan original amount',
  ];
  const columns = listColumnFields(db, 'referral_source');
  const columnTexts = listColumnValues(db, columns);
  const rows = sourcesFor(db, actor, url.searchParams).map((source) => [
    source.name,
    labelOf(REFERRAL_KINDS, source.kind),
    source.linked_name,
    source.owner_name,
    source.active ? 'Yes' : 'No',
    source.metrics.referred,
    source.metrics.won,
    dollars(source.metrics.wonCents),
    source.metrics.loans,
    dollars(source.metrics.loanCents),
    ...columnTexts(source.id),
  ]);
  return csvResult('referral-sources.csv', [[...header, ...listColumnHeaders(columns)], ...rows]);
}
