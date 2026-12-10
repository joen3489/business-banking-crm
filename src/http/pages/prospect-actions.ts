import type { ProspectListRow } from '../../commands/prospect-lists.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import type { EntryRow } from './prospect-data.ts';
import { addDetails } from './record-layout.ts';
import { dateField, postForm, textAreaField } from './widgets.ts';

function entryPath(list: ProspectListRow, entry: EntryRow, verb: string): string {
  return `/prospecting/${encodeURIComponent(list.id)}/entries/${encodeURIComponent(entry.id)}/${verb}`;
}

/** Email, one small Edit (follow-up date and note) and Remove for one entry. */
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
  const email = canEmail
    ? html`<a class="button secondary small" href="${entryPath(list, entry, 'email')}">Email</a>`
    : '';
  const remove = postForm(entryPath(list, entry, 'remove'), 'Remove', [], entry.version, {
    small: true,
    confirm: true,
  });
  return html`<div class="row-actions">${email}${edit}${remove}</div>`;
}
