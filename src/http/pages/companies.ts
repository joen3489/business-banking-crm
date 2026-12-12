import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { COMPANY_ROLES, ENTITY_TYPES, labelOf } from '../../domain/vocab.ts';
import { AppError } from '../../errors.ts';
import { formatRate } from '../../money.ts';
import type { FieldSpec } from '../forms.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath, contactPath } from '../paths.ts';
import { applyCustomFilters } from '../../domain/custom-filters.ts';
import { customDetailsCard, newRecordInputs } from './custom-details.ts';
import {
  customFilterInputs,
  customQuery,
  listColumnCells,
  listColumnFields,
  listColumnHeaders,
  listColumnValues,
} from './custom-list.ts';

import { companyManagerControl, relationshipManagerValue } from './tableau-panel.ts';
import { companyPanels } from './panels.ts';
import { relationshipBanner } from './prospect-flag.ts';
import type { PanelExtras } from './panels.ts';
import { bulkAddForm, bulkEnabled, pickBox } from './prospect-panel.ts';
import { card, csvButton, listCard, pageHeader, pill } from './layout-widgets.ts';
import {
  addDetails,
  money,
  emptyRow,
  panel,
  recordColumns,
  recordHeader,
  recordIdentity,
  summaryList,
} from './record-layout.ts';
import {
  contactOptions,
  csvResult,
  dateField,
  moneyField,
  postForm,
  selectField,
  table,
  textAreaField,
  textField,
  vocabOptions,
} from './widgets.ts';
import type { Option } from './widgets.ts';
import { pageOf, pager } from './paging.ts';
import { listCompanies, peopleAtCompany, readFilters } from './directory-data.ts';
import { emailLink, phoneLink } from './contact-links.ts';
import { apolloMarker } from './contact-apollo.ts';
import { bulkLookupLink } from './enrichment-bulk.ts';
import type { CompanyListRow, PersonRow } from './directory-data.ts';
import {
  archiveForm,
  canWrite,
  createAnywayField,
  filterForm,
  filterQuery,
  isManager,
  lifecycleFilter,
  notContactedFilter,
  lifecyclePill,
  roleEditForm,
} from './directory-widgets.ts';

type CompanyRow = {
  id: string;
  legal_name: string;
  dba_name: string | null;
  entity_type: string | null;
  naics_code: string | null;
  industry: string | null;
  annual_revenue_cents: number | null;
  employee_count: number | null;
  website: string | null;
  website_domain: string | null;
  founded_year: number | null;
  phone: string | null;
  street: string | null;
  city: string | null;
  state: string | null;
  postal_code: string | null;
  branch_id: string | null;
  branch_name: string | null;
  owner_id: string | null;
  owner_name: string | null;
  lifecycle: string;
  notes: string | null;
  archived_at: string | null;
  version: number;
};

export const COMPANY_SPEC: FieldSpec = {
  legalName: 'text',
  dbaName: 'text',
  entityType: 'text',
  naicsCode: 'text',
  industry: 'text',
  annualRevenueCents: 'dollars',
  employeeCount: 'int',
  website: 'text',
  websiteDomain: 'text',
  foundedYear: 'int',
  phone: 'text',
  street: 'text',
  city: 'text',
  state: 'text',
  postalCode: 'text',
  branchId: 'text',
  notes: 'text',
};

export function branchOptions(db: DatabaseSync): Option[] {
  const rows = db
    .prepare('SELECT id, name FROM branches WHERE archived = 0 ORDER BY name COLLATE NOCASE')
    .all() as { id: string; name: string }[];
  return rows.map((row) => [row.id, row.name] as const);
}

function companyFields(db: DatabaseSync, existing?: CompanyRow): SafeHtml[] {
  const company: Partial<CompanyRow> = existing ?? {};
  const text = (label: string, name: string, value: unknown, max = 200) =>
    textField(label, name, value, { max });
  return [
    textField('Legal name', 'legalName', company.legal_name, { required: true, max: 200 }),
    text('DBA name', 'dbaName', company.dba_name),
    selectField(
      'Entity type',
      'entityType',
      vocabOptions(ENTITY_TYPES, company.entity_type),
      company.entity_type ?? '',
      'Not set',
    ),
    text('NAICS code', 'naicsCode', company.naics_code, 10),
    text('Industry', 'industry', company.industry, 120),
    moneyField('Annual revenue ($)', 'annualRevenueDollars', company.annual_revenue_cents ?? null),
    textField('Employees', 'employeeCount', company.employee_count, { type: 'number', max: 8 }),
    text('Website', 'website', company.website),
    text('Website domain', 'websiteDomain', company.website_domain, 120),
    textField('Founded (year)', 'foundedYear', company.founded_year, { type: 'number', max: 4 }),
    text('Phone', 'phone', company.phone, 40),
    text('Street', 'street', company.street),
    text('City', 'city', company.city, 100),
    text('State', 'state', company.state, 40),
    text('Postal code', 'postalCode', company.postal_code, 20),
    selectField('Branch', 'branchId', branchOptions(db), company.branch_id ?? '', 'No branch'),
    textAreaField('Notes', 'notes', company.notes, 4000),
  ];
}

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
    ${listColumnCells(extra)}
  </tr>`;
}

export function companiesPage(db: DatabaseSync, actor: Actor, url: URL): SafeHtml {
  const filters = readFilters(url);
  const branch = selectField('Branch', 'branch', branchOptions(db), filters.branch, 'Any');
  const found = applyCustomFilters(
    db,
    'company',
    url.searchParams,
    listCompanies(db, actor, filters),
  );
  const slice = pageOf(found, url.searchParams);
  const columns = listColumnFields(db, 'company');
  const columnTexts = listColumnValues(db, columns);
  const pick = bulkEnabled(db, actor);
  const rows = slice.rows.map((company) => companyRow(company, pick, columnTexts(company.id)));
  const headers = [
    'Company',
    'Lifecycle',
    'Relationship manager',
    'Branch',
    'City',
    ...listColumnHeaders(columns),
  ];
  const add = canWrite(actor)
    ? html`<a class="button primary" href="/companies/new">New company</a>`
    : html``;
  const duplicates = isManager(actor)
    ? html`<a class="button" href="/companies/duplicates">Possible duplicates</a>`
    : html``;
  return layout(
    'Companies',
    html`${pageHeader('Companies', undefined, [duplicates, csvButton(`/companies.csv?${filterQuery(filters)}${customQuery(url.searchParams)}`), bulkLookupLink(actor, `source=companies&${filterQuery(filters)}${customQuery(url.searchParams)}`), add])}
    ${listCard(
      html`${bulkAddForm(db, actor, table(pick ? ['', ...headers] : headers, rows, 'No companies match.'))}${pager(slice, url.searchParams)}`,
      filterForm(db, filters, [
        lifecycleFilter(filters),
        branch,
        notContactedFilter(filters),
        ...customFilterInputs(db, 'company', url.searchParams),
      ]),
    )}`,
  );
}

export function companiesCsv(db: DatabaseSync, actor: Actor, url: URL) {
  const found = listCompanies(db, actor, readFilters(url));
  const columns = listColumnFields(db, 'company');
  const columnTexts = listColumnValues(db, columns);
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
    company.archived_at ? 'archived' : '',
    ...columnTexts(company.id),
  ]);
  const header = ['Name', 'DBA', 'Entity type', 'Industry', 'Lifecycle', 'Relationship manager'];
  return csvResult('companies.csv', [
    [...header, 'Branch', 'City', 'State', 'Archived', ...listColumnHeaders(columns)],
    ...rows,
  ]);
}

export function newCompanyPage(db: DatabaseSync): SafeHtml {
  const fields = [
    ...companyFields(db),
    ...newRecordInputs(db, 'company'),
    ...createAnywayField('/companies'),
  ];
  return layout(
    'New company',
    html`${pageHeader('New company')}
    ${card('Company', postForm('/companies', 'Create company', fields))}`,
  );
}

function loadCompany(db: DatabaseSync, id: string): CompanyRow {
  const row = db
    .prepare(
      `SELECT c.*, b.name AS branch_name, u.display_name AS owner_name
       FROM companies c LEFT JOIN branches b ON b.id = c.branch_id
       LEFT JOIN users u ON u.id = c.owner_id WHERE c.id = ?`,
    )
    .get(id) as CompanyRow | undefined;
  if (!row) {
    throw new AppError(404, 'Company not found');
  }
  return row;
}

function personRow(company: CompanyRow, person: PersonRow, writable: boolean): SafeHtml {
  const base = companyPath(company.id, `/people/${encodeURIComponent(person.link_id)}`);
  const end =
    writable && !person.ended_on ? postForm(`${base}/end`, 'End role', [], person.version) : '';
  const edit = writable ? roleEditForm(`${base}/update`, person) : '';
  const period = person.ended_on ? `Ended ${person.ended_on}` : (person.started_on ?? '');
  return html`<tr>
    <td>
      ${recordIdentity(contactPath(person.contact_id), person.display_name)}${apolloMarker(person)}
    </td>
    <td>${labelOf(COMPANY_ROLES, person.role)}</td>
    <td>${person.ownership_bps === null ? '' : formatRate(person.ownership_bps)}</td>
    <td>${period}</td>
    <td>${emailLink(person.email)}</td>
    <td>${phoneLink(person.phone)}</td>
    ${writable ? html`<td>${edit}${end}</td>` : ''}
  </tr>`;
}

function addPersonForm(db: DatabaseSync, company: CompanyRow): SafeHtml {
  const action = companyPath(company.id, '/people');
  const form = postForm(action, 'Add person', [
    selectField('Contact', 'contactId', contactOptions(db), '', 'Choose a contact'),
    selectField('Role', 'role', vocabOptions(COMPANY_ROLES), 'employee'),
    textField('Ownership (%)', 'ownershipBpsPercent', '', { max: 7 }),
    dateField('Started', 'startedOn'),
  ]);
  const create = html`<a href="/contacts/new?companyId=${encodeURIComponent(company.id)}"
    >Add a new contact here</a
  >`;
  const scan = html`<a href="/cards/new?companyId=${encodeURIComponent(company.id)}"
    >Add a card for this company</a
  >`;
  return addDetails({
    id: 'add-person',
    summary: 'Add a person',
    formAction: action,
    body: html`${form}${create} ${scan}`,
  });
}

function peopleCard(db: DatabaseSync, actor: Actor, company: CompanyRow): SafeHtml {
  const writable = canWrite(actor);
  const headers = ['Name', 'Role', 'Ownership', 'Since', 'Email', 'Phone'];
  const rows = peopleAtCompany(db, company.id).map((person) =>
    personRow(company, person, writable),
  );
  const add = writable ? addPersonForm(db, company) : '';
  if (rows.length === 0) {
    return emptyRow('No people recorded yet', add);
  }
  const body = table(writable ? [...headers, ''] : headers, rows, 'No people recorded yet.');
  return card('People', html`${body}${add}`);
}

function summaryCard(company: CompanyRow): SafeHtml {
  return card(
    'Summary',
    summaryList([
      { label: 'Entity type', value: labelOf(ENTITY_TYPES, company.entity_type) },
      {
        label: 'Industry',
        value: [company.industry, company.naics_code].filter(Boolean).join(' / '),
      },
      { label: 'Annual revenue', value: money(company.annual_revenue_cents) },
      { label: 'Employees', value: String(company.employee_count ?? '') },
      { label: 'Founded', value: String(company.founded_year ?? '') },
    ]),
  );
}

function sideColumn(db: DatabaseSync, actor: Actor, company: CompanyRow): SafeHtml[] {
  const more = customDetailsCard(db, actor, 'company', company.id);
  const address = [company.street, company.city, company.state, company.postal_code];
  const details = card(
    'Details',
    summaryList([
      { label: 'Relationship manager', value: relationshipManagerValue(db, company) },
      { label: 'Branch', value: company.branch_name ?? '' },
      { label: 'Phone', value: phoneLink(company.phone) },
      { label: 'Website', value: company.website ?? '' },
      { label: 'Address', value: address.filter(Boolean).join(', ') },
      { label: 'Notes', value: company.notes ?? '' },
    ]),
  );
  if (!canWrite(actor)) {
    return [details, more];
  }
  const base = companyPath(company.id);
  const edit = addDetails({
    id: 'edit',
    summary: 'Edit company',
    formAction: `${base}/update`,
    body: postForm(`${base}/update`, 'Save', companyFields(db, company), company.version),
  });
  const owner = companyManagerControl(db, actor, company);
  return [details, more, panel(html`${owner}${edit}${archiveForm(base, company)}`)];
}

export function companyPage(
  db: DatabaseSync,
  actor: Actor,
  id: string,
  extras: PanelExtras = {},
): SafeHtml {
  const company = loadCompany(db, id);
  const badges = html`${lifecyclePill(company.lifecycle)}${company.archived_at ? pill('Archived', 'warn') : ''}`;
  const panels = companyPanels.map((draw) => html`${draw(db, actor, id, extras)}`);
  return layout(
    company.legal_name,
    html`${recordHeader({
      collection: { label: 'Companies', href: '/companies' },
      title: company.legal_name,
      subtitle: company.dba_name ?? undefined,
      badge: badges,
      symbol: 'building',
      actions: html`${extras.email ?? ''}<a class="button" href="${companyPath(id, '/prep')}"
          >Meeting prep</a
        >`,
    })}
    ${relationshipBanner(db, actor, id)}
    ${recordColumns(
      [
        summaryCard(company),
        ...panels.slice(0, 1),
        peopleCard(db, actor, company),
        ...panels.slice(1),
      ],
      sideColumn(db, actor, company),
    )}`,
  );
}
