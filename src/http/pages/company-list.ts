import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { ENTITY_TYPES, RELATIONSHIP_TIERS, labelOf } from '../../domain/vocab.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath } from '../paths.ts';
import { applyCustomFilters } from '../../domain/custom-filters.ts';
import {
  customColumns,
  customFilterInputs,
  customQuery,
  listColumnFields,
  listColumnHeaders,
  listColumnValues,
} from './custom-list.ts';
import { allPicked, bulkOwnerControls, bulkOwnerNotice, selectAllHeading } from './bulk-owner.ts';
import {
  columnChooser,
  columnKeys,
  columnOffers,
  columnsChosen,
  columnsQuery,
  customOffers,
} from './column-chooser.ts';
import { chosenCsvRows, columnTable, pickColumns } from './table.ts';
import type { ListColumn } from './table.ts';
import { dayTag } from './when.ts';
import { bulkAddForm, bulkEnabled, pickBox } from './prospect-panel.ts';
import { csvButton, listCard, pageHeader, pill } from './layout-widgets.ts';
import { recordIdentity } from './record-layout.ts';
import { branchOptions } from './companies.ts';
import { checkboxField, csvResult, selectField, vocabOptions } from './widgets.ts';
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
  openDeals: (company) => company.open_deals,
  lastContact: (company) => company.last_contact,
  branch: (company) => company.branch_name,
  city: (company) => company.city,
  tier: (company) => company.tier,
  industry: (company) => company.industry,
  state: (company) => company.state,
};

export const COMPANY_DEFAULT_SORT: SortState = { key: 'name', dir: 'asc' };

type Column = ListColumn<CompanyListRow>;

/** A plain column that shows and exports one text. */
function textColumn(key: string, heading: string, text: (row: CompanyListRow) => string | null) {
  return {
    key,
    heading,
    sort: key,
    cell: (row: CompanyListRow) => html`<td>${text(row) ?? ''}</td>`,
    csv: text,
  };
}

/** Every column the companies list can draw, in its order; see LIST_COLUMNS.companies. */
const COMPANY_COLUMNS: Column[] = [
  {
    key: 'name',
    heading: 'Company',
    sort: 'name',
    cell: (company) =>
      html`<td>
        ${recordIdentity(companyPath(company.id), company.legal_name, company.dba_name ?? '')}
        ${company.archived_at ? pill('Archived', 'warn') : ''}
      </td>`,
    csv: (company) => company.legal_name,
  },
  {
    key: 'lifecycle',
    heading: 'Lifecycle',
    sort: 'lifecycle',
    cell: (company) => html`<td>${lifecyclePill(company.lifecycle)}</td>`,
    csv: (company) => company.lifecycle,
  },
  textColumn('owner', 'Relationship manager', (company) => company.owner_name),
  {
    key: 'openDeals',
    heading: 'Open deals',
    sort: 'openDeals',
    numeric: true,
    cell: (company) => html`<td>${company.open_deals || ''}</td>`,
    csv: (company) => company.open_deals,
  },
  {
    key: 'lastContact',
    heading: 'Last contact',
    sort: 'lastContact',
    cell: (company) =>
      html`<td>${company.last_contact ? dayTag(company.last_contact) : 'Never'}</td>`,
    csv: (company) => company.last_contact,
  },
  textColumn('branch', 'Branch', (company) => company.branch_name),
  textColumn('city', 'City', (company) => company.city),
  textColumn('tier', 'Tier', (company) => labelOf(RELATIONSHIP_TIERS, company.tier)),
  textColumn('industry', 'Industry', (company) => company.industry),
  textColumn('state', 'State', (company) => company.state),
];

/** The companies list's columns for this address; Branch drops out while no company has one. */
function companyListColumns(db: DatabaseSync, url: URL, rows: CompanyListRow[]) {
  const custom = customColumns<CompanyListRow>(db, listColumnFields(db, 'company'));
  const offers = columnOffers('companies', customOffers(custom));
  const anyBranch = rows.some((company) => company.branch_name);
  const keys = columnKeys('companies', url.searchParams, offers).filter(
    (key) => key !== 'branch' || anyBranch,
  );
  return { offers, keys, shown: pickColumns([...COMPANY_COLUMNS, ...custom], keys, 'name') };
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
  const params = url.searchParams;
  const branch = selectField('Branch', 'branch', branchOptions(db), filters.branch, 'Any');
  const listed = listCompanies(db, actor, filters);
  const current = readSort(params, COMPANY_SORT, COMPANY_DEFAULT_SORT);
  const found = sortRows(applyCustomFilters(db, 'company', params, listed), COMPANY_SORT, current);
  const slice = pageOf(found, params);
  const columns = companyListColumns(db, url, found);
  const owners = bulkOwnerControls(db, actor, 'companies');
  const ticked = allPicked(params);
  const pick = bulkEnabled(db, actor, owners !== '')
    ? {
        cell: (company: CompanyListRow) =>
          pickBox('companyId', company.id, company.legal_name, ticked),
        heading: selectAllHeading('/companies', params),
      }
    : undefined;
  const body = columnTable(columns.shown, slice.rows, {
    emptyText: 'No companies match.',
    sort: { current, params },
    pick,
  });
  const add = canWrite(actor)
    ? html`<a class="button primary" href="/companies/new">New company</a>`
    : html``;
  const query = `${filterQuery(filters)}${customQuery(params)}`;
  const chooser = columnChooser('/companies', params, columns.offers, columns.keys);
  return layout(
    'Companies',
    html`${bulkOwnerNotice(db, actor, 'companies', params)}${pageHeader('Companies', undefined, [csvButton(`/companies.csv?${query}${columnsQuery(params)}`), bulkLookupLink(actor, `source=companies&${query}`), duplicatesLink(db, actor, 'company'), add])}
    ${savedViewBar(db, actor, 'companies', chooser)}
    ${listCard(
      html`${bulkAddForm(db, actor, body, owners)}${pager(slice, params)}`,
      filterForm(db, filters, [
        lifecycleFilter(filters),
        branch,
        notContactedFilter(filters),
        ...coverageFilters(filters),
        ...customFilterInputs(db, 'company', params),
      ]),
    )}`,
  );
}

export function companiesCsv(db: DatabaseSync, actor: Actor, url: URL) {
  const found = listCompanies(db, actor, readFilters(url));
  if (columnsChosen('companies', url.searchParams)) {
    const rows = applyCustomFilters(db, 'company', url.searchParams, found);
    const { shown } = companyListColumns(db, url, rows);
    return csvResult('companies.csv', chosenCsvRows(shown, rows));
  }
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
