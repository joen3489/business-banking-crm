import { duplicatesLink } from './duplicates.ts';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath, contactPath } from '../paths.ts';
import { applyCustomFilters } from '../../domain/custom-filters.ts';
import {
  customColumns,
  customFilterInputs,
  customQuery,
  listColumnFields,
  listColumnHeaders,
  listColumnValues,
} from './custom-list.ts';
import { bulkEnrollControls } from './sequence-enroll.ts';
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
import { bulkAddForm, bulkEnabled, pickBox } from './prospect-panel.ts';
import { pageOf, pager } from './paging.ts';
import { csvButton, listCard, pageHeader, pill } from './layout-widgets.ts';
import { recordIdentity } from './record-layout.ts';
import { csvResult } from './widgets.ts';
import { listContacts, readFilters } from './directory-data.ts';
import { emailLink, phoneLink } from './contact-links.ts';
import { apolloMarker } from './contact-apollo.ts';
import type { ContactListRow } from './directory-data.ts';
import { savedViewBar } from './saved-view-tabs.ts';
import { readSort, sortRows } from './sorting.ts';
import type { SortColumns, SortState } from './sorting.ts';
import {
  canWrite,
  filterForm,
  filterQuery,
  foundFilter,
  notContactedFilter,
} from './directory-widgets.ts';

/** The sort keys of the contacts list; the default is the name. */
export const CONTACT_SORT: SortColumns<ContactListRow> = {
  name: (contact) => contact.display_name,
  company: (contact) => contact.companies,
  email: (contact) => contact.email,
  phone: (contact) => contact.phone,
  owner: (contact) => contact.owner_name,
  title: (contact) => contact.title,
};

export const CONTACT_DEFAULT_SORT: SortState = { key: 'name', dir: 'asc' };

/** Each current company of the contact, linked to its page. */
function companyLinks(contact: ContactListRow): SafeHtml {
  const companies = JSON.parse(contact.company_links ?? '[]') as { id: string; name: string }[];
  const links = companies.map(
    (company, index) =>
      html`${index ? ', ' : ''}<a href="${companyPath(company.id)}">${company.name}</a>`,
  );
  return html`${links}`;
}

/** Every column the contacts list can draw, in its order; see LIST_COLUMNS.contacts. */
const CONTACT_COLUMNS: ListColumn<ContactListRow>[] = [
  {
    key: 'name',
    heading: 'Contact',
    sort: 'name',
    cell: (contact) =>
      html`<td class="r-title r-keep-sub">
        ${recordIdentity(contactPath(contact.id), contact.display_name, contact.title ?? '')}
        ${contact.archived_at ? pill('Archived', 'warn') : ''}${apolloMarker(contact)}
      </td>`,
    csv: (contact) => contact.display_name,
  },
  {
    key: 'company',
    heading: 'Company',
    sort: 'company',
    cell: (contact) => html`<td class="r-sub r-strong">${companyLinks(contact)}</td>`,
    csv: (contact) => contact.companies,
  },
  {
    key: 'email',
    heading: 'Email',
    sort: 'email',
    cell: (contact) => html`<td class="r-sub">${emailLink(contact.email)}</td>`,
    csv: (contact) => contact.email,
  },
  {
    key: 'phone',
    heading: 'Phone',
    sort: 'phone',
    cell: (contact) => html`<td class="r-end">${phoneLink(contact.phone)}</td>`,
    csv: (contact) => contact.phone,
  },
  {
    key: 'owner',
    heading: 'Owner',
    sort: 'owner',
    cell: (contact) => html`<td>${contact.owner_name ?? ''}</td>`,
    csv: (contact) => contact.owner_name,
  },
  {
    key: 'title',
    heading: 'Title',
    sort: 'title',
    cell: (contact) => html`<td>${contact.title ?? ''}</td>`,
    csv: (contact) => contact.title,
  },
];

/** The contacts list's columns for this address. */
function contactListColumns(db: DatabaseSync, params: URLSearchParams) {
  const custom = customColumns<ContactListRow>(db, listColumnFields(db, 'contact'));
  const offers = columnOffers('contacts', customOffers(custom));
  const keys = columnKeys('contacts', params, offers);
  return { offers, keys, shown: pickColumns([...CONTACT_COLUMNS, ...custom], keys, 'name') };
}

/** The bulk enroll and owner controls, and the checkbox column they need. */
function contactPicks(db: DatabaseSync, actor: Actor, params: URLSearchParams, canEnroll: boolean) {
  const enrollment = canEnroll && canWrite(actor) ? bulkEnrollControls(db, actor) : '';
  const owners = bulkOwnerControls(db, actor, 'contacts');
  const enroll: SafeHtml | '' =
    enrollment === '' && owners === '' ? '' : html`${enrollment}${owners}`;
  const ticked = allPicked(params);
  const pick = bulkEnabled(db, actor, enroll !== '')
    ? {
        cell: (contact: ContactListRow) =>
          pickBox('contactId', contact.id, contact.display_name, ticked),
        heading: selectAllHeading('/contacts', params),
      }
    : undefined;
  return { enroll, pick };
}

export function contactsPage(
  db: DatabaseSync,
  actor: Actor,
  url: URL,
  canEnroll = false,
): SafeHtml {
  const filters = readFilters(url);
  const params = url.searchParams;
  const current = readSort(params, CONTACT_SORT, CONTACT_DEFAULT_SORT);
  const found = sortRows(
    applyCustomFilters(db, 'contact', params, listContacts(db, actor, filters)),
    CONTACT_SORT,
    current,
  );
  const slice = pageOf(found, params);
  const columns = contactListColumns(db, params);
  const { enroll, pick } = contactPicks(db, actor, params, canEnroll);
  const body = columnTable(columns.shown, slice.rows, {
    emptyText: 'No contacts match.',
    sort: { current, params },
    pick,
    className: 'phone-rows',
  });
  const add = canWrite(actor)
    ? html`<a class="button primary" href="/contacts/new">New contact</a>`
    : html``;
  const csv = `/contacts.csv?${filterQuery(filters)}${customQuery(params)}${columnsQuery(params)}`;
  const chooser = columnChooser('/contacts', params, columns.offers, columns.keys);
  return layout(
    'Contacts',
    html`${bulkOwnerNotice(db, actor, 'contacts', params)}${pageHeader('Contacts', undefined, [csvButton(csv), duplicatesLink(db, actor, 'contact'), add])}
    ${savedViewBar(db, actor, 'contacts', chooser)}
    ${listCard(
      html`${bulkAddForm(db, actor, body, enroll)}${pager(slice, params)}`,
      filterForm(db, filters, [
        notContactedFilter(filters),
        foundFilter(filters),
        ...customFilterInputs(db, 'contact', params),
      ]),
    )}`,
  );
}

export function contactsCsv(db: DatabaseSync, actor: Actor, url: URL) {
  const found = listContacts(db, actor, readFilters(url));
  if (columnsChosen('contacts', url.searchParams)) {
    const rows = applyCustomFilters(db, 'contact', url.searchParams, found);
    const { shown } = contactListColumns(db, url.searchParams);
    return csvResult('contacts.csv', chosenCsvRows(shown, rows));
  }
  const columns = listColumnFields(db, 'contact');
  const columnTexts = listColumnValues(db, columns, true);
  const rows = applyCustomFilters(db, 'contact', url.searchParams, found).map((contact) => [
    contact.display_name,
    contact.title,
    contact.companies,
    contact.email,
    contact.phone,
    contact.owner_name,
    contact.archived_at ? 'archived' : '',
    ...columnTexts(contact.id),
  ]);
  const header = ['Name', 'Title', 'Companies', 'Email', 'Phone', 'Owner', 'Archived'];
  return csvResult('contacts.csv', [[...header, ...listColumnHeaders(columns)], ...rows]);
}
