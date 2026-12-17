import type { DatabaseSync } from 'node:sqlite';
import { COMPANY_ROLES, labelOf } from '../../domain/vocab.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath, contactPath } from '../paths.ts';
import { methodsOfContact } from './directory-data.ts';
import { LIFECYCLES, lifecyclePill } from './directory-widgets.ts';
import { actionBar, openFormLink } from './record-bar.ts';

type CurrentCompany = { id: string; legal_name: string; lifecycle: string; role: string };

/** The company the person works at now: their current role at the first company by name. */
export function currentCompany(db: DatabaseSync, contactId: string): CurrentCompany | undefined {
  return db
    .prepare(
      `SELECT c.id, c.legal_name, c.lifecycle, l.role
       FROM company_contacts l JOIN companies c ON c.id = l.company_id
       WHERE l.contact_id = ? AND l.ended_on IS NULL
       ORDER BY c.legal_name COLLATE NOCASE, l.id LIMIT 1`,
    )
    .get(contactId) as CurrentCompany | undefined;
}

type HeaderContact = {
  id: string;
  title: string | null;
  lifecycle: string;
  owner_name?: string | null;
};

/** " · Owner: Priya Nair", so the header says whose contact this is; nothing when unowned. */
function ownerNote(contact: HeaderContact): SafeHtml | '' {
  return contact.owner_name ? html` · Owner: ${contact.owner_name}` : '';
}

/**
 * "Owner at Tallgrass Farm Supply (Member) · Owner: Priya Nair" under the name, and the tag that goes with it. A person
 * at a company takes the company's membership; a person with no company keeps their own lifecycle tag.
 */
export function contactIdentity(
  db: DatabaseSync,
  contact: HeaderContact,
): { subtitle: SafeHtml | undefined; lifecycle: SafeHtml | '' } {
  const company = currentCompany(db, contact.id);
  if (!company) {
    return {
      subtitle:
        contact.title || contact.owner_name
          ? html`${contact.title ?? ''}${ownerNote(contact)}`
          : undefined,
      lifecycle: lifecyclePill(contact.lifecycle),
    };
  }
  const role = contact.title ?? labelOf(COMPANY_ROLES, company.role);
  const standing = labelOf(LIFECYCLES, company.lifecycle);
  const subtitle = html`${role} at
    <a href="${companyPath(company.id)}">${company.legal_name}</a>
    (${standing})${ownerNote(contact)}`;
  return { subtitle, lifecycle: '' };
}

/** Call, Email, Log and the prep sheet of the person's company: what a banker does from a contact. */
export function contactBar(
  db: DatabaseSync,
  contactId: string,
  writer: boolean,
  email: SafeHtml | undefined,
): SafeHtml {
  const methods = methodsOfContact(db, contactId);
  const first = (kind: string) =>
    methods.find((method) => method.kind === kind && method.is_primary) ??
    methods.find((method) => method.kind === kind);
  const phone = first('phone');
  const address = first('email');
  const company = currentCompany(db, contactId);
  const dial = phone?.value.replace(/[^\d+]/g, '');
  const call = dial ? html`<a class="button small primary" href="${`tel:${dial}`}">Call</a>` : '';
  const mail = address
    ? (email ?? html`<a class="button small" href="${`mailto:${address.value}`}">Email</a>`)
    : '';
  const prep = company
    ? html`<a
        class="button small"
        href="${companyPath(company.id, '/prep')}"
        aria-label="Meeting prep for ${company.legal_name}"
        >Prep</a
      >`
    : '';
  const log = writer ? openFormLink(contactPath(contactId), 'log-call', 'Log') : '';
  return actionBar('Contact actions', [call, mail, log, prep]);
}
