import { duplicatesLink } from './duplicates.ts';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { contactPath } from '../paths.ts';
import { applyCustomFilters } from '../../domain/custom-filters.ts';
import {
  customFilterInputs,
  customQuery,
  listColumnCells,
  listColumnFields,
  listColumnHeaders,
  listColumnValues,
} from './custom-list.ts';
import { bulkEnrollControls } from './sequence-enroll.ts';
import { bulkOwnerControls, bulkOwnerNotice } from './bulk-owner.ts';
import { bulkAddForm, bulkEnabled, pickBox } from './prospect-panel.ts';
import { pageOf, pager } from './paging.ts';
import { csvButton, listCard, pageHeader, pill } from './layout-widgets.ts';
import { recordIdentity } from './record-layout.ts';
import { csvResult, table } from './widgets.ts';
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
};

export const CONTACT_DEFAULT_SORT: SortState = { key: 'name', dir: 'asc' };

const CONTACT_HEADINGS: Array<[string, string]> = [
  ['Contact', 'name'],
  ['Company', 'company'],
  ['Email', 'email'],
  ['Phone', 'phone'],
  ['Owner', 'owner'],
];

function contactRow(contact: ContactListRow, pick: boolean, extra: string[]): SafeHtml {
  const archived = contact.archived_at ? pill('Archived', 'warn') : '';
  const found = apolloMarker(contact);
  return html`<tr>
    ${pick ? pickBox('contactId', contact.id, contact.display_name) : ''}
    <td class="r-title r-keep-sub">
      ${recordIdentity(contactPath(contact.id), contact.display_name, contact.title ?? '')}
      ${archived}${found}
    </td>
    <td class="r-sub r-strong">${contact.companies ?? ''}</td>
    <td class="r-sub">${emailLink(contact.email)}</td>
    <td class="r-end">${phoneLink(contact.phone)}</td>
    <td>${contact.owner_name ?? ''}</td>
    ${listColumnCells(extra)}
  </tr>`;
}

export function contactsPage(
  db: DatabaseSync,
  actor: Actor,
  url: URL,
  canEnroll = false,
): SafeHtml {
  const filters = readFilters(url);
  const current = readSort(url.searchParams, CONTACT_SORT, CONTACT_DEFAULT_SORT);
  const found = sortRows(
    applyCustomFilters(db, 'contact', url.searchParams, listContacts(db, actor, filters)),
    CONTACT_SORT,
    current,
  );
  const slice = pageOf(found, url.searchParams);
  const columns = listColumnFields(db, 'contact');
  const columnTexts = listColumnValues(db, columns);
  const enrollment = canEnroll && canWrite(actor) ? bulkEnrollControls(db, actor) : '';
  const owners = bulkOwnerControls(db, actor, 'contacts');
  const enroll = enrollment === '' && owners === '' ? '' : html`${enrollment}${owners}`;
  const pick = bulkEnabled(db, actor, enroll !== '');
  const rows = slice.rows.map((contact) => contactRow(contact, pick, columnTexts(contact.id)));
  const headers = [...CONTACT_HEADINGS.map(([heading]) => heading), ...listColumnHeaders(columns)];
  const keys = CONTACT_HEADINGS.map(([, key]) => key);
  const sort = { current, params: url.searchParams, keys: pick ? ['', ...keys] : keys };
  const add = canWrite(actor)
    ? html`<a class="button primary" href="/contacts/new">New contact</a>`
    : html``;
  return layout(
    'Contacts',
    html`${bulkOwnerNotice(db, actor, 'contacts', url.searchParams)}${pageHeader('Contacts', undefined, [csvButton(`/contacts.csv?${filterQuery(filters)}${customQuery(url.searchParams)}`), duplicatesLink(db, actor, 'contact'), add])}
    ${savedViewBar(db, actor, 'contacts')}
    ${listCard(
      html`${bulkAddForm(db, actor, table(pick ? ['', ...headers] : headers, rows, 'No contacts match.', [], [], { sort, className: 'phone-rows' }), enroll)}${pager(slice, url.searchParams)}`,
      filterForm(db, filters, [
        notContactedFilter(filters),
        foundFilter(filters),
        ...customFilterInputs(db, 'contact', url.searchParams),
      ]),
    )}`,
  );
}

export function contactsCsv(db: DatabaseSync, actor: Actor, url: URL) {
  const found = listContacts(db, actor, readFilters(url));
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
