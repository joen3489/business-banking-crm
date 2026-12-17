import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { COMPANY_ROLES, labelOf } from '../../domain/vocab.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath, contactPath, referralSourcePath } from '../paths.ts';
import { emailLink, phoneLink } from './contact-links.ts';
import { methodsOfContact } from './directory-data.ts';
import { card } from './layout-widgets.ts';
import { actionBar, openFormLink } from './record-bar.ts';
import { emptyRow } from './record-layout.ts';
import { table } from './widgets.ts';
import type { SourceRow } from './referral-data.ts';

type FirmPerson = { id: string; display_name: string; title: string | null; role: string | null };

/** The people at the firm: the linked contact, or the current people of the linked company. */
export function peopleOfSource(db: DatabaseSync, source: SourceRow): FirmPerson[] {
  if (source.contact_id) {
    return db
      .prepare(
        `SELECT id, display_name, title, NULL AS role FROM contacts
         WHERE id = ? AND archived_at IS NULL`,
      )
      .all(source.contact_id) as FirmPerson[];
  }
  if (!source.company_id) {
    return [];
  }
  return db
    .prepare(
      `SELECT k.id, k.display_name, k.title, l.role FROM company_contacts l
       JOIN contacts k ON k.id = l.contact_id
       WHERE l.company_id = ? AND l.ended_on IS NULL AND k.archived_at IS NULL
       ORDER BY k.display_name COLLATE NOCASE, k.id`,
    )
    .all(source.company_id) as FirmPerson[];
}

function firstMethod(db: DatabaseSync, contactId: string, kind: string): string | null {
  const methods = methodsOfContact(db, contactId).filter((method) => method.kind === kind);
  return (methods.find((method) => method.is_primary) ?? methods[0])?.value ?? null;
}

function personRow(db: DatabaseSync, person: FirmPerson): SafeHtml {
  const role = person.title ?? (person.role ? labelOf(COMPANY_ROLES, person.role) : '');
  return html`<tr>
    <td class="r-title"><a href="${contactPath(person.id)}">${person.display_name}</a></td>
    <td class="r-sub">${role}</td>
    <td class="r-sub">${phoneLink(firstMethod(db, person.id, 'phone'))}</td>
    <td class="r-sub">${emailLink(firstMethod(db, person.id, 'email'))}</td>
  </tr>`;
}

function addPersonLink(source: SourceRow, writer: boolean): SafeHtml | '' {
  if (!writer || !source.company_id) {
    return '';
  }
  const href = `/contacts/new?companyId=${encodeURIComponent(source.company_id)}`;
  return html`<a class="button small" href="${href}">Add a person</a>`;
}

/** The firm's people with phone and email; when nothing is linked, how to link the firm. */
export function referralPeopleCard(db: DatabaseSync, source: SourceRow, writer: boolean): SafeHtml {
  const people = peopleOfSource(db, source);
  const add = addPersonLink(source, writer);
  if (people.length === 0) {
    const hint = source.company_id
      ? 'Nobody at this firm yet'
      : 'No people: link the firm’s company or contact to list its people';
    const edit = writer ? openFormLink(referralSourcePath(source.id), 'edit', 'Edit source') : '';
    return emptyRow(hint, add || edit);
  }
  const rows = people.map((person) => personRow(db, person));
  return card(
    'People',
    html`${table(['Name', 'Role', 'Phone', 'Email'], rows, '', [], [], { className: 'phone-rows' })}
    ${add ? html`<p>${add}</p>` : ''}`,
  );
}

/** "Linked to": the contact, company or colleague the source stands for, as a link. */
export function linkedToValue(source: SourceRow): SafeHtml | string {
  if (source.contact_id) {
    return html`<a href="${contactPath(source.contact_id)}">${source.linked_name}</a>`;
  }
  if (source.company_id) {
    return html`<a href="${companyPath(source.company_id)}">${source.linked_name}</a>`;
  }
  return source.linked_name ?? 'Nothing linked yet';
}

/** Log a call, Add task, Email and Add a person: what a banker does from a referral source. */
export function referralBar(db: DatabaseSync, actor: Actor, source: SourceRow): SafeHtml {
  const writer = actor.role !== 'analyst';
  const base = referralSourcePath(source.id);
  const address = peopleOfSource(db, source)
    .map((person) => firstMethod(db, person.id, 'email'))
    .find((value) => value !== null);
  const mail = address ? html`<a class="button small" href="${`mailto:${address}`}">Email</a>` : '';
  return actionBar('Referral source actions', [
    writer ? openFormLink(base, 'log-call', 'Log a call') : '',
    writer ? openFormLink(base, 'add-task', 'Add task') : '',
    mail,
    addPersonLink(source, writer),
  ]);
}
