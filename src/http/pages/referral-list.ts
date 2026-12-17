import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { sightOf } from '../../auth/sight.ts';
import { configuredDateOf, configuredToday } from '../../dates.ts';
import { contactCutoff, contactDaysFrom } from '../../domain/last-contact.ts';
import { REFERRAL_KINDS, labelOf } from '../../domain/vocab.ts';
import { formatWholeDollars } from '../../money.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import type { RouteResult } from '../router.ts';
import { companyPath, contactPath, referralSourcePath } from '../paths.ts';
import { allPicked, selectAllHeading } from './bulk-owner.ts';
import {
  NO_METRICS,
  lastContactBySource,
  listSources,
  metricsBySource,
  windowStart,
} from './referral-data.ts';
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
import { bulkAddForm, bulkEnabled, pickBox } from './prospect-panel.ts';
import { recordIdentity } from './record-layout.ts';
import { dayTag } from './when.ts';
import {
  csvResult,
  filterActions,
  selectField,
  table,
  userOptions,
  vocabOptions,
} from './widgets.ts';
import type { Option } from './widgets.ts';

type Filters = { kind: string; owner: string; active: string; sort: string; days: number };
export type SourceWithMetrics = SourceRow & { metrics: Metrics; last_contact: string | null };

/** The "Not contacted in" choices a source list offers. */
const DAY_OPTIONS: Option[] = [
  ['30', '30 days'],
  ['60', '60 days'],
  ['90', '90 days'],
];
const SORTS = ['name', 'won', 'last', 'recent'];

const ACTIVE_OPTIONS: Option[] = [
  ['yes', 'Active'],
  ['no', 'Inactive'],
  ['all', 'All'],
];
const SORT_OPTIONS: Option[] = [
  ['name', 'Name'],
  ['won', 'Won amount'],
  ['last', 'Last contacted (longest ago first)'],
  ['recent', 'Last contacted (newest first)'],
];

function filtersFrom(params: URLSearchParams): Filters {
  const active = params.get('active') ?? 'yes';
  return {
    kind: params.get('kind') ?? '',
    owner: params.get('owner') ?? '',
    active: ACTIVE_OPTIONS.some(([value]) => value === active) ? active : 'yes',
    sort: SORTS.find((sort) => sort === params.get('sort')) ?? 'name',
    days: contactDaysFrom(params.get('days')),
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
  const lasts = lastContactBySource(db, sight);
  const cutoff = filters.days ? contactCutoff(filters.days, configuredToday()) : '';
  const found = listSources(db)
    .filter((source) => matches(source, filters, actor))
    .filter((source) => !cutoff || (lasts.get(source.id) ?? '') < cutoff);
  const rows = applyCustomFilters(db, 'referral_source', params, found).map((source) => ({
    ...source,
    metrics: metrics.get(source.id) ?? NO_METRICS,
    last_contact: lasts.get(source.id) ?? null,
  }));
  return sortedBy(rows, filters.sort);
}

/** Won amount, or last contact either way round (never contacted first when oldest is first). */
function sortedBy(rows: SourceWithMetrics[], sort: string): SourceWithMetrics[] {
  const last = (source: SourceWithMetrics) => source.last_contact ?? '';
  if (sort === 'won') {
    rows.sort((left, right) => right.metrics.wonCents - left.metrics.wonCents);
  } else if (sort === 'last') {
    rows.sort((left, right) => last(left).localeCompare(last(right)));
  } else if (sort === 'recent') {
    rows.sort((left, right) => last(right).localeCompare(last(left)));
  }
  return rows;
}

/** The contact or company a source is, linked; a staff member is named without a link. */
function linkedCell(source: SourceRow): SafeHtml | string {
  const name = source.linked_name ?? '';
  if (source.contact_id) {
    return html`<a href="${contactPath(source.contact_id)}">${name}</a>`;
  }
  return source.company_id ? html`<a href="${companyPath(source.company_id)}">${name}</a>` : name;
}

function sourceRow(
  source: SourceWithMetrics,
  extra: string[],
  pick: boolean,
  ticked = false,
): SafeHtml {
  const { metrics } = source;
  return html`<tr>
    ${pick ? pickBox('referralSourceId', source.id, source.name, ticked) : ''}
    <td>${recordIdentity(referralSourcePath(source.id), source.name)}</td>
    <td>${labelOf(REFERRAL_KINDS, source.kind)}</td>
    <td>${linkedCell(source)}</td>
    <td>${source.owner_name ?? 'Unassigned'}</td>
    <td>${source.active ? 'Yes' : pill('Inactive', 'warn')}</td>
    <td>${source.last_contact ? dayTag(source.last_contact) : 'Never'}</td>
    <td>${metrics.referred}</td>
    <td>${metrics.won}</td>
    <td>${formatWholeDollars(metrics.wonCents)}</td>
    <td>${metrics.loans}</td>
    <td>${formatWholeDollars(metrics.loanCents)}</td>
    ${listColumnCells(extra)}
  </tr>`;
}

function filterForm(db: DatabaseSync, filters: Filters, params: URLSearchParams): SafeHtml {
  const owners: Option[] = [['mine', 'Mine'], ['unassigned', 'Unassigned'], ...userOptions(db)];
  return html`<form class="filters" method="get" action="/referral-sources">
    ${selectField('Kind', 'kind', vocabOptions(REFERRAL_KINDS), filters.kind, 'All kinds')}
    ${selectField('Owner', 'owner', owners, filters.owner, 'Everyone')}
    ${selectField('Show', 'active', ACTIVE_OPTIONS, filters.active)}
    ${selectField('Not contacted in', 'days', DAY_OPTIONS, String(filters.days || ''), 'Any')}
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
  'Last contacted',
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
  const pick = bulkEnabled(db, actor);
  const ticked = allPicked(url.searchParams);
  const rows = slice.rows.map((source) => sourceRow(source, columnTexts(source.id), pick, ticked));
  const headers = [...HEADERS, ...listColumnHeaders(columns)];
  const numeric = pick ? [8, 9, 10, 11, 12] : [7, 8, 9, 10, 11];
  return layout(
    'Referral sources',
    html`${pageHeader('Referral sources', undefined, [csv, html`${add}`])}
    ${listCard(
      html`${bulkAddForm(db, actor, table(pick ? ['', ...headers] : headers, rows, 'No referral sources match.', numeric, [], { firstHeading: pick ? selectAllHeading('/referral-sources', url.searchParams) : undefined, scroll: true }))}${pager(slice, url.searchParams)}`,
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
    'Last contacted',
    'Deals referred',
    'Deals won',
    'Won amount',
    'Loans booked',
    'Loan original amount',
  ];
  const columns = listColumnFields(db, 'referral_source');
  const columnTexts = listColumnValues(db, columns, true);
  const rows = sourcesFor(db, actor, url.searchParams).map((source) => [
    source.name,
    labelOf(REFERRAL_KINDS, source.kind),
    source.linked_name,
    source.owner_name,
    source.active ? 'Yes' : 'No',
    source.last_contact ? configuredDateOf(source.last_contact) : null,
    source.metrics.referred,
    source.metrics.won,
    dollars(source.metrics.wonCents),
    source.metrics.loans,
    dollars(source.metrics.loanCents),
    ...columnTexts(source.id),
  ]);
  return csvResult('referral-sources.csv', [[...header, ...listColumnHeaders(columns)], ...rows]);
}
