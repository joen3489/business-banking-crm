import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { ENTITY_TYPES, RELATIONSHIP_TIERS, labelOf } from '../../domain/vocab.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath } from '../paths.ts';
import { applyCustomFilters } from '../../domain/custom-filters.ts';
import {
  customFilterInputs,
  customQuery,
  listColumnCells,
  listColumnFields,
  listColumnHeaders,
  listColumnValues,
} from './custom-list.ts';
import { bulkOwnerControls, bulkOwnerNotice } from './bulk-owner.ts';
import { bulkAddForm, bulkEnabled, pickBox } from './prospect-panel.ts';
import { csvButton, listCard, pageHeader, pill } from './layout-widgets.ts';
import { recordIdentity } from './record-layout.ts';
import { branchOptions } from './companies.ts';
import { checkboxField, csvResult, selectField, table, vocabOptions } from './widgets.ts';
import { pageOf, pager } from './paging.ts';
import { listCompanies, readFilters } from './directory-data.ts';
import { duplicatesLink } from './duplicates.ts';
import { bulkLookupLink } from './enrichment-bulk.ts';
import type { CompanyListRow, ListFilters } from './directory-data.ts';
import { savedViewBar } from './saved-view-tabs.ts';
import { readSort, sortRows } from './sorting.ts';
import type { SortColumns, SortState } from './sorting.ts';
import {
  canWrite,
  filterForm,
  filterQuery,
  lifecycleFilter,
  notContactedFilter,
  lifecyclePill,
} from './directory-widgets.ts';

/** The sort keys of the companies list; the default is the name. */
export const COMPANY_SORT: SortColumns<CompanyListRow> = {
  name: (company) => company.legal_name,
  lifecycle: (company) => company.lifecycle,
  owner: (company) => company.owner_name,
  branch: (company) => company.branch_name,
  city: (company) => company.city,
  tier: (company) => company.tier,
};

export const COMPANY_DEFAULT_SORT: SortState = { key: 'name', dir: 'asc' };

const COMPANY_HEADINGS: Array<[string, string]> = [
  ['Company', 'name'],
  ['Lifecycle', 'lifecycle'],
  ['Relationship manager', 'owner'],
  ['Branch', 'branch'],
  ['City', 'city'],
  ['Tier', 'tier'],
];

function companyRow(company: CompanyListRow, pick: boolean, extra: string[]): SafeHtml {
  const archived = company.archived_at ? pill('Archived', 'warn') : '';
  return html`<tr>
    ${pick ? pickBox('companyId', company.id, company.legal_name) : ''}
    <td>
      ${recordIdentity(companyPath(company.id), company.legal_name, company.dba_name ?? '')}
      ${archived}
    </td>
    <td>${lifecyclePill(company.lifecycle)}</td>
    <td>${company.owner_name ?? ''}</td>
    <td>${company.branch_name ?? ''}</td>
    <td>${company.city ?? ''}</td>
    <td>${labelOf(RELATIONSHIP_TIERS, company.tier)}</td>
    ${listColumnCells(extra)}
  </tr>`;
}

/** Tier, "Due for a touch" and "On my team": the relationship coverage filters. */
function coverageFilters(filters: ListFilters): SafeHtml[] {
  return [
    selectField('Tier', 'tier', vocabOptions(RELATIONSHIP_TIERS), filters.tier, 'Any'),
    checkboxField('Due for a touch', 'due', filters.due === '1'),
    selectField('Relationship team', 'team', [['mine', 'On my team']], filters.team, 'Anyone'),
  ];
}

export function companiesPage(db: DatabaseSync, actor: Actor, url: URL): SafeHtml {
  const filters = readFilters(url);
  const branch = selectField('Branch', 'branch', branchOptions(db), filters.branch, 'Any');
  const listed = listCompanies(db, actor, filters);
  const current = readSort(url.searchParams, COMPANY_SORT, COMPANY_DEFAULT_SORT);
  const found = sortRows(
    applyCustomFilters(db, 'company', url.searchParams, listed),
    COMPANY_SORT,
    current,
  );
  const slice = pageOf(found, url.searchParams);
  const columns = listColumnFields(db, 'company');
  const columnTexts = listColumnValues(db, columns);
  const owners = bulkOwnerControls(db, actor, 'companies');
  const pick = bulkEnabled(db, actor, owners !== '');
  const rows = slice.rows.map((company) => companyRow(company, pick, columnTexts(company.id)));
  const headers = [...COMPANY_HEADINGS.map(([heading]) => heading), ...listColumnHeaders(columns)];
  const keys = COMPANY_HEADINGS.map(([, key]) => key);
  const sort = { current, params: url.searchParams, keys: pick ? ['', ...keys] : keys };
  const add = canWrite(actor)
    ? html`<a class="button primary" href="/companies/new">New company</a>`
    : html``;
  return layout(
    'Companies',
    html`${bulkOwnerNotice(db, actor, 'companies', url.searchParams)}${pageHeader('Companies', undefined, [csvButton(`/companies.csv?${filterQuery(filters)}${customQuery(url.searchParams)}`), bulkLookupLink(actor, `source=companies&${filterQuery(filters)}${customQuery(url.searchParams)}`), duplicatesLink(db, actor, 'company'), add])}
    ${savedViewBar(db, actor, 'companies')}
    ${listCard(
      html`${bulkAddForm(db, actor, table(pick ? ['', ...headers] : headers, rows, 'No companies match.', [], [], { sort }), owners)}${pager(slice, url.searchParams)}`,
      filterForm(db, filters, [
        lifecycleFilter(filters),
        branch,
        notContactedFilter(filters),
        ...coverageFilters(filters),
        ...customFilterInputs(db, 'company', url.searchParams),
      ]),
    )}`,
  );
}

export function companiesCsv(db: DatabaseSync, actor: Actor, url: URL) {
  const found = listCompanies(db, actor, readFilters(url));
  const columns = listColumnFields(db, 'company');
  const columnTexts = listColumnValues(db, columns, true);
  const rows = applyCustomFilters(db, 'company', url.searchParams, found).map((company) => [
    company.legal_name,
    company.dba_name,
    labelOf(ENTITY_TYPES, company.entity_type),
    company.industry,
    company.lifecycle,
    company.owner_name,
    company.branch_name,
    company.city,
    company.state,
    labelOf(RELATIONSHIP_TIERS, company.tier),
    company.archived_at ? 'archived' : '',
    ...columnTexts(company.id),
  ]);
  const header = ['Name', 'DBA', 'Entity type', 'Industry', 'Lifecycle', 'Relationship manager'];
  return csvResult('companies.csv', [
    [...header, 'Branch', 'City', 'State', 'Tier', 'Archived', ...listColumnHeaders(columns)],
    ...rows,
  ]);
}
