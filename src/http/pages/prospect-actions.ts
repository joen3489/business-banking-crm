import type { ProspectListRow } from '../../commands/prospect-lists.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import type { EntryRow } from './prospect-data.ts';
import { addDetails } from './record-layout.ts';
import { createAnywayField } from './directory-widgets.ts';
import {
  dateField,
  postForm,
  selectField,
  textAreaField,
  textField,
  vocabOptions,
} from './widgets.ts';
import { COMPANY_ROLES } from '../../domain/vocab.ts';

function entryPath(list: ProspectListRow, entry: EntryRow, verb: string): string {
  return `/prospecting/${encodeURIComponent(list.id)}/entries/${encodeURIComponent(entry.id)}/${verb}`;
}

/** The fold that makes the contact for a company-only entry; the entry moves onto the new contact. */
function addContactFold(list: ProspectListRow, entry: EntryRow): SafeHtml {
  const action = entryPath(list, entry, 'contact');
  const fields = [
    textField('First name', 'firstName', '', { max: 80 }),
    textField('Last name', 'lastName', '', { max: 80 }),
    textField('Email', 'email', '', { max: 200 }),
    textField('Phone', 'phone', '', { max: 40 }),
    selectField('Role at the company', 'role', vocabOptions(COMPANY_ROLES), 'other'),
    ...createAnywayField(action),
  ];
  return addDetails({
    id: `contact-${entry.id}`,
    summary: 'Add contact',
    formAction: action,
    body: postForm(action, 'Add contact', fields, entry.version),
  });
}

/**
 * Email, one small Edit (follow-up date and note), Add contact and Remove for one entry, folded
 * under one Actions disclosure so the row stays narrow at every width.
 */
export function prospectActions(
  list: ProspectListRow,
  entry: EntryRow,
  canEmail = false,
): SafeHtml {
  const followUp = entryPath(list, entry, 'follow-up');
  const note = entryPath(list, entry, 'note');
  const forms = html`${postForm(
    followUp,
    'Save follow-up',
    [dateField('Next follow-up', 'date', entry.next_follow_up)],
    entry.version,
  )}
  ${postForm(
    note,
    'Save note',
    [textAreaField('Note', 'note', entry.note ?? '', 2000)],
    entry.version,
  )}`;
  const edit = addDetails({
    id: `edit-${entry.id}`,
    summary: 'Edit',
    formAction: followUp,
    body: forms,
  });
  const email =
    canEmail && !entry.referral_source_id
      ? html`<a class="button secondary small" href="${entryPath(list, entry, 'email')}">Email</a>`
      : '';
  const addContact = entry.company_id && !entry.contact_id ? addContactFold(list, entry) : '';
  const remove = postForm(entryPath(list, entry, 'remove'), 'Remove', [], entry.version, {
    small: true,
    confirm: true,
  });
  const actions = html`${email}${edit}${addContact}${remove}`;
  // A form that came back with an error stays in view: its fold opens the Actions fold too.
  const open = /<details class="add"[^>]*\sopen[\s>]/.test(actions.value);
  return html`<details class="row-more" ${open ? 'open' : ''}>
    <summary>Actions</summary>
    <div class="row-actions">${actions}</div>
  </details>`;
}
