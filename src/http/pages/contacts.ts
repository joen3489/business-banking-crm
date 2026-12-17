import { starButton } from '../favorites.ts';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { COMPANY_ROLES, labelOf } from '../../domain/vocab.ts';
import { AppError } from '../../errors.ts';
import { formatRate } from '../../money.ts';
import type { FieldSpec } from '../forms.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath, contactPath } from '../paths.ts';
import { customDetailsCard, newRecordInputs } from './custom-details.ts';
import { contactPanels } from './panels.ts';
import { contactBar, contactIdentity } from './contact-header.ts';
import { contactMethodsCard, methodFormFailed, methodsEditor } from './contact-methods.ts';
import { contactCounts } from './record-counts.ts';
import { drawSlots, layoutSections } from './record-sections.ts';
import type { PanelExtras } from './panels.ts';
import { card, pageHeader, pill } from './layout-widgets.ts';
import {
  addDetails,
  breadcrumb,
  cancelLink,
  emptyRow,
  panel,
  recordColumns,
  recordHeader,
  recordIdentity,
  recordTitle,
  summaryList,
} from './record-layout.ts';
import {
  companyOptions,
  postForm,
  selectField,
  table,
  textAreaField,
  textField,
  vocabOptions,
} from './widgets.ts';
import { companiesOfContact } from './directory-data.ts';
import { colleaguesLines, contactConnections } from './contact-connections.ts';
import { apolloContactCard, apolloMarker } from './contact-apollo.ts';
import { doNotEmailForm, doNotEmailLine, doNotEmailMarker } from './contact-do-not-email.ts';
import {
  archiveForm,
  canWrite,
  createAnywayField,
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
  do_not_email_at: string | null;
  do_not_email_by: string | null;
  do_not_email_note: string | null;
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

/** The hidden field that ties a form to the not-logged list row it came from. */
export function unloggedField(unloggedId: string | undefined): SafeHtml[] {
  return unloggedId ? [html`<input type="hidden" name="unloggedId" value="${unloggedId}" />`] : [];
}

/** What a new contact form starts with when it is opened from a row of the not-logged mail list. */
export type ContactPrefill = {
  firstName?: string;
  lastName?: string;
  email?: string;
  companyId?: string;
  /** The list row to remove once the contact is saved. */
  unloggedId?: string;
};

function contactFields(contact?: ContactRow, prefill: ContactPrefill = {}): SafeHtml[] {
  return [
    textField('First name', 'firstName', contact?.first_name ?? prefill.firstName, { max: 80 }),
    textField('Last name', 'lastName', contact?.last_name ?? prefill.lastName, { max: 80 }),
    textField('Title', 'title', contact?.title, {
      max: 120,
      autocomplete: 'organization-title',
    }),
    textAreaField('Notes', 'notes', contact?.notes, 4000),
  ];
}

export function newContactPage(db: DatabaseSync, url: URL, prefill: ContactPrefill = {}): SafeHtml {
  const companyId = url.searchParams.get('companyId') ?? prefill.companyId ?? '';
  const asked = (name: 'firstName' | 'lastName' | 'email') =>
    prefill[name] ?? url.searchParams.get(name) ?? undefined;
  const named = { firstName: asked('firstName'), lastName: asked('lastName') };
  const fields = [
    ...contactFields(undefined, named),
    textField('Email', 'email', asked('email') ?? '', { type: 'email', max: 200 }),
    textField('Phone', 'phone', '', { max: 40 }),
    selectField('Company', 'companyId', companyOptions(db), companyId, 'No company'),
    selectField('Role at company', 'role', vocabOptions(COMPANY_ROLES), 'employee'),
    ...newRecordInputs(db, 'contact'),
    ...createAnywayField('/contacts'),
    ...unloggedField(prefill.unloggedId),
  ];
  return layout(
    'New contact',
    html`${breadcrumb('Contacts', '/contacts', 'New contact')} ${pageHeader('New contact')}
    ${card(
      'Contact',
      postForm('/contacts', 'Create contact', fields, undefined, {
        grid: true,
        extraButton: cancelLink('/contacts'),
      }),
    )}`,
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
    html`${table(writable ? [...headers, ''] : headers, rows, 'Not linked to a company.')}
    ${colleaguesLines(db, contact.id)}`,
  );
}

function sideColumn(db: DatabaseSync, actor: Actor, contact: ContactRow): SafeHtml[] {
  const more = customDetailsCard(db, actor, 'contact', contact.id);
  const methods = contactMethodsCard(db, contact.id);
  const details = card(
    'Details',
    summaryList([
      { label: 'Owner', value: contact.owner_name ?? 'Unowned' },
      { label: 'Title', value: contact.title ?? '' },
      { label: 'Notes', value: contact.notes ?? '' },
    ]),
  );
  if (!canWrite(actor)) {
    return [methods, details, more];
  }
  const base = contactPath(contact.id);
  const owner = ownerForm(db, actor, base, contact);
  return [
    methods,
    details,
    more,
    panel(
      html`${owner}${editContact(db, contact)}${doNotEmailForm(contact)}${archiveForm(base, contact)}`,
    ),
  ];
}

function editContact(db: DatabaseSync, contact: ContactRow): SafeHtml {
  const base = contactPath(contact.id);
  return addDetails({
    id: 'edit',
    summary: 'Edit contact',
    formAction: `${base}/update`,
    requested: methodFormFailed(db, contact.id),
    body: html`${postForm(`${base}/update`, 'Save', contactFields(contact), contact.version)}
    ${methodsEditor(db, contact.id)}`,
  });
}

/** The identity line, then where the person was met and the referral source they stand for. */
function headerLines(
  identity: SafeHtml | undefined,
  connections: SafeHtml | '',
): SafeHtml | undefined {
  if (!identity && !connections) {
    return undefined;
  }
  return html`${identity ?? ''}${connections}`;
}

export function contactPage(
  db: DatabaseSync,
  actor: Actor,
  id: string,
  extras: PanelExtras = {},
): SafeHtml {
  const contact = loadContact(db, id);
  const identity = contactIdentity(db, contact);
  const badges = html`${identity.lifecycle}${contact.archived_at ? pill('Archived', 'warn') : ''}${apolloMarker(contact)}${doNotEmailMarker(contact)}`;
  const slots = drawSlots(db, actor, id, extras, contactPanels);
  const companies = {
    info: { id: 'companies', label: 'Companies' },
    out: companiesCard(db, actor, contact),
  };
  slots.splice(slots.findIndex((slot) => slot.info?.id === 'timeline') + 1, 0, companies);
  const { nav, body } = layoutSections(slots, contactCounts(db, actor, id));
  return layout(
    recordTitle('Contact', contact.display_name),
    html`${extras.notice ?? ''}${recordHeader({
      collection: { label: 'Contacts', href: '/contacts' },
      title: contact.display_name,
      subtitle: headerLines(identity.subtitle, contactConnections(db, actor, id)),
      badge: html`${badges}${starButton(db, actor, 'contact', id)}`,
      symbol: 'people',
    })}
    ${contactBar(db, id, canWrite(actor), extras.email)} ${nav}
    ${recordColumns(html`${doNotEmailLine(db, contact)}${apolloContactCard(db, actor, id)}${body}`, sideColumn(db, actor, contact))}`,
  );
}
