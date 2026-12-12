import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { COMPANY_ROLES, labelOf } from '../../domain/vocab.ts';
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
import { contactPanels } from './panels.ts';
import type { PanelExtras } from './panels.ts';
import { bulkEnrollControls } from './sequence-enroll.ts';
import { bulkAddForm, bulkEnabled, pickBox } from './prospect-panel.ts';
import { pageOf, pager } from './paging.ts';
import { duplicatesLink } from './duplicates.ts';
import { card, csvButton, listCard, pageHeader, pill } from './layout-widgets.ts';
import {
  addDetails,
  emptyRow,
  panel,
  recordColumns,
  recordHeader,
  recordIdentity,
  summaryList,
} from './record-layout.ts';
import {
  companyOptions,
  csvResult,
  postForm,
  selectField,
  table,
  textAreaField,
  textField,
  vocabOptions,
} from './widgets.ts';
import {
  companiesOfContact,
  listContacts,
  methodsOfContact,
  readFilters,
} from './directory-data.ts';
import { emailLink, methodLink, phoneLink } from './contact-links.ts';
import { apolloContactCard, apolloMarker } from './contact-apollo.ts';
import type { ContactListRow, MethodRow } from './directory-data.ts';
import {
  archiveForm,
  canWrite,
  createAnywayField,
  filterForm,
  filterQuery,
  foundFilter,
  lifecyclePill,
  notContactedFilter,
  ownerForm,
  roleEditForm,
} from './directory-widgets.ts';

type ContactRow = {
  id: string;
  first_name: string;
  last_name: string;
  display_name: string;
  title: string | null;
  notes: string | null;
  lifecycle: string;
  owner_id: string | null;
  owner_name: string | null;
  archived_at: string | null;
  found_by: string | null;
  met_at: string | null;
  version: number;
};

export const CONTACT_SPEC: FieldSpec = {
  firstName: 'text',
  lastName: 'text',
  title: 'text',
  notes: 'text',
};
export const NEW_CONTACT_SPEC: FieldSpec = {
  ...CONTACT_SPEC,
  email: 'text',
  phone: 'text',
  companyId: 'text',
  role: 'text',
  confirmDuplicate: 'flag',
};

function contactFields(contact?: ContactRow): SafeHtml[] {
  return [
    textField('First name', 'firstName', contact?.first_name, { max: 80 }),
    textField('Last name', 'lastName', contact?.last_name, { max: 80 }),
    textField('Title', 'title', contact?.title, {
      max: 120,
      autocomplete: 'organization-title',
    }),
    textAreaField('Notes', 'notes', contact?.notes, 4000),
  ];
}

function contactRow(contact: ContactListRow, pick: boolean, extra: string[]): SafeHtml {
  const archived = contact.archived_at ? pill('Archived', 'warn') : '';
  const found = apolloMarker(contact);
  return html`<tr>
    ${pick ? pickBox('contactId', contact.id, contact.display_name) : ''}
    <td>
      ${recordIdentity(contactPath(contact.id), contact.display_name, contact.title ?? '')}
      ${archived}${found}
    </td>
    <td>${contact.companies ?? ''}</td>
    <td>${emailLink(contact.email)}</td>
    <td>${phoneLink(contact.phone)}</td>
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
  const found = applyCustomFilters(
    db,
    'contact',
    url.searchParams,
    listContacts(db, actor, filters),
  );
  const slice = pageOf(found, url.searchParams);
  const columns = listColumnFields(db, 'contact');
  const columnTexts = listColumnValues(db, columns);
  const enroll = canEnroll && canWrite(actor) ? bulkEnrollControls(db, actor) : '';
  const pick = bulkEnabled(db, actor, enroll !== '');
  const rows = slice.rows.map((contact) => contactRow(contact, pick, columnTexts(contact.id)));
  const headers = ['Contact', 'Company', 'Email', 'Phone', 'Owner', ...listColumnHeaders(columns)];
  const add = canWrite(actor)
    ? html`<a class="button primary" href="/contacts/new">New contact</a>`
    : html``;
  return layout(
    'Contacts',
    html`${pageHeader('Contacts', undefined, [csvButton(`/contacts.csv?${filterQuery(filters)}${customQuery(url.searchParams)}`), duplicatesLink(db, actor, 'contact'), add])}
    ${listCard(
      html`${bulkAddForm(db, actor, table(pick ? ['', ...headers] : headers, rows, 'No contacts match.'), enroll)}${pager(slice, url.searchParams)}`,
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
  const columnTexts = listColumnValues(db, columns);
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

export function newContactPage(db: DatabaseSync, url: URL): SafeHtml {
  const companyId = url.searchParams.get('companyId') ?? '';
  const fields = [
    ...contactFields(),
    textField('Email', 'email', '', { type: 'email', max: 200 }),
    textField('Phone', 'phone', '', { max: 40 }),
    selectField('Company', 'companyId', companyOptions(db), companyId, 'No company'),
    selectField('Role at company', 'role', vocabOptions(COMPANY_ROLES), 'employee'),
    ...newRecordInputs(db, 'contact'),
    ...createAnywayField('/contacts'),
  ];
  return layout(
    'New contact',
    html`${pageHeader('New contact')}
    ${card('Contact', postForm('/contacts', 'Create contact', fields))}`,
  );
}

function loadContact(db: DatabaseSync, id: string): ContactRow {
  const row = db
    .prepare(
      `SELECT t.*, u.display_name AS owner_name FROM contacts t
       LEFT JOIN users u ON u.id = t.owner_id WHERE t.id = ?`,
    )
    .get(id) as ContactRow | undefined;
  if (!row) {
    throw new AppError(404, 'Contact not found');
  }
  return row;
}

function methodItem(contact: ContactRow, method: MethodRow, writable: boolean): SafeHtml {
  const base = contactPath(contact.id, `/methods/${encodeURIComponent(method.id)}`);
  const primary = html`${method.is_primary ? pill('Primary', 'good') : ''}${
    method.bounced_at ? pill('Email bounced', 'warn') : ''
  }`;
  const label = method.label ? html` <span class="sub">${method.label}</span>` : '';
  if (!writable) {
    return html`<li>${methodLink(method.kind, method.value)}${label} ${primary}</li>`;
  }
  const makePrimary = method.is_primary
    ? ''
    : postForm(`${base}/primary`, 'Make primary', [], method.version);
  const edit = addDetails({
    id: `edit-${method.id}`,
    summary: 'Edit',
    formAction: `${base}/update`,
    body: postForm(
      `${base}/update`,
      'Save',
      [
        textField('Value', 'value', method.value, { required: true, max: 200 }),
        textField('Label', 'label', method.label, { max: 40 }),
      ],
      method.version,
    ),
  });
  const remove = postForm(`${base}/remove`, 'Remove', [], method.version);
  const works = method.bounced_at
    ? addDetails({
        id: `works-${method.id}`,
        summary: 'Email works again',
        formAction: `${base}/email-works`,
        body: postForm(
          `${base}/email-works`,
          'Clear the bounce flag',
          [textField('Note', 'note', '', { required: true, max: 200 })],
          method.version,
        ),
      })
    : '';
  return html`<li>
    ${methodLink(method.kind, method.value)}${label} ${primary} ${makePrimary} ${works} ${edit}
    ${remove}
  </li>`;
}

function contactMethodsCard(db: DatabaseSync, actor: Actor, contact: ContactRow): SafeHtml {
  const writable = canWrite(actor);
  const methods = methodsOfContact(db, contact.id);
  const group = (kind: string, title: string) => {
    const items = methods
      .filter((method) => method.kind === kind)
      .map((method) => methodItem(contact, method, writable));
    return html`<h3>${title}</h3>
      ${
        items.length
          ? html`<ul>
              ${items}
            </ul>`
          : html`<p class="sub">None yet.</p>`
      }`;
  };
  const action = contactPath(contact.id, '/methods');
  const add = writable
    ? addDetails({
        id: 'add-method',
        summary: 'Add an email or phone',
        formAction: action,
        body: postForm(action, 'Add', [
          selectField(
            'Kind',
            'kind',
            [
              ['email', 'Email'],
              ['phone', 'Phone'],
            ],
            'email',
          ),
          textField('Value', 'value', '', { required: true, max: 200 }),
          textField('Label', 'label', '', { max: 40 }),
        ]),
      })
    : '';
  return card(
    'Emails and phones',
    html`${group('email', 'Emails')}${group('phone', 'Phones')}${add}`,
  );
}

function companiesCard(db: DatabaseSync, actor: Actor, contact: ContactRow): SafeHtml {
  const writable = canWrite(actor);
  const rows = companiesOfContact(db, contact.id).map((role) => {
    const base = contactPath(contact.id, `/roles/${encodeURIComponent(role.link_id)}`);
    const end =
      writable && !role.ended_on ? postForm(`${base}/end`, 'End role', [], role.version) : '';
    const edit = writable ? roleEditForm(`${base}/update`, role) : '';
    const share = role.ownership_bps === null ? '' : ` (${formatRate(role.ownership_bps)})`;
    const period = role.ended_on ? `Ended ${role.ended_on}` : (role.started_on ?? '');
    return html`<tr>
      <td>${recordIdentity(companyPath(role.company_id), role.legal_name)}</td>
      <td>${labelOf(COMPANY_ROLES, role.role)}${share}</td>
      <td>${period}</td>
      ${writable ? html`<td>${edit}${end}</td>` : ''}
    </tr>`;
  });
  const headers = ['Company', 'Role', 'Since'];
  if (rows.length === 0) {
    return emptyRow('Not linked to a company');
  }
  return card(
    'Companies',
    table(writable ? [...headers, ''] : headers, rows, 'Not linked to a company.'),
  );
}

function sideColumn(db: DatabaseSync, actor: Actor, contact: ContactRow): SafeHtml[] {
  const more = customDetailsCard(db, actor, 'contact', contact.id);
  const details = card(
    'Details',
    summaryList([
      { label: 'Owner', value: contact.owner_name ?? 'Unowned' },
      { label: 'Title', value: contact.title ?? '' },
      { label: 'Notes', value: contact.notes ?? '' },
    ]),
  );
  if (!canWrite(actor)) {
    return [details, more];
  }
  const base = contactPath(contact.id);
  const edit = addDetails({
    id: 'edit',
    summary: 'Edit contact',
    formAction: `${base}/update`,
    body: postForm(`${base}/update`, 'Save', contactFields(contact), contact.version),
  });
  return [
    details,
    more,
    panel(html`${ownerForm(db, actor, base, contact)}${edit}${archiveForm(base, contact)}`),
  ];
}

export function contactPage(
  db: DatabaseSync,
  actor: Actor,
  id: string,
  extras: PanelExtras = {},
): SafeHtml {
  const contact = loadContact(db, id);
  const badges = html`${lifecyclePill(contact.lifecycle)}${contact.archived_at ? pill('Archived', 'warn') : ''}${apolloMarker(contact)}`;
  const panels = contactPanels.map((draw) => html`${draw(db, actor, id, extras)}`);
  return layout(
    contact.display_name,
    html`${extras.notice ?? ''}${recordHeader({
      collection: { label: 'Contacts', href: '/contacts' },
      title: contact.display_name,
      subtitle: contact.title ?? undefined,
      badge: badges,
      symbol: 'people',
      actions: extras.email,
    })}
    ${recordColumns(
      [
        contactMethodsCard(db, actor, contact),
        apolloContactCard(db, actor, id),
        ...panels.slice(0, 1),
        companiesCard(db, actor, contact),
        ...panels.slice(1),
      ],
      sideColumn(db, actor, contact),
    )}`,
  );
}
