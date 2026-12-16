import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import type { UnloggedList, UnloggedRow } from '../../mail/unlogged.ts';
import { card, pageHeader } from './layout-widgets.ts';
import { breadcrumb } from './record-layout.ts';
import { checkboxField, postForm, table } from './widgets.ts';
import { whenTag } from './when.ts';

export const UNLOGGED_PATH = '/me/outlook/not-logged';

export const UNLOGGED_NOTICES: Record<string, string> = {
  removed: 'Removed from the list.',
  setting: 'Saved.',
  'setting-later':
    'Saved. Outlook could not be read just now, so the list fills as the next sync brings in mail.',
};

const SETTING_LABEL = 'Keep a private list of mail from people who are not contacts';

/** The setting on the Outlook page: what is kept, for whom and how long, with a link to the list. */
export function unloggedSettingCard(keep: boolean, waiting: number, canEdit: boolean): SafeHtml {
  const form = canEdit
    ? postForm(`${UNLOGGED_PATH}/setting`, 'Save', [checkboxField(SETTING_LABEL, 'enabled', keep)])
    : '';
  const link = keep
    ? html`<p><a href="${UNLOGGED_PATH}">Open your Not logged list (${waiting})</a></p>`
    : '';
  return card(
    'Mail from people who are not contacts',
    html`<p>
        Off unless you turn it on. When it is on, the sender, subject and date of mail from an
        outside address that matches no contact are kept for 14 days, for you and administrators
        only, so you can add the person from it. Message text, recipients and attachments are never
        kept, and nothing is kept for mail that mentions an account, routing or Social Security
        number. Turning it off or disconnecting Outlook deletes the list.
      </p>
      ${form} ${link}`,
  );
}

function senderCell(row: UnloggedRow): SafeHtml {
  const name = row.from_name ? html`<strong>${row.from_name}</strong><br />` : '';
  return html`${name}<span class="muted">${row.from_address}</span>`;
}

function actionsCell(row: UnloggedRow): SafeHtml {
  const base = `${UNLOGGED_PATH}/${encodeURIComponent(row.id)}`;
  return html`<div class="actions">
    <a class="button small primary" href="${base}/contact">Add as contact</a>
    <a class="button small" href="${base}/relationship">Start a relationship from this</a>
    ${postForm(`${base}/dismiss`, 'Dismiss', [])}
  </div>`;
}

/** The list: newest first, sender, subject and date. An admin looking at a banker's list sees no actions. */
export function unloggedPage(list: UnloggedList, canAct: boolean, notice?: string): SafeHtml {
  const rows = list.rows.map(
    (row) =>
      html`<tr>
        <td>${senderCell(row)}</td>
        <td>${row.subject || 'No subject'}</td>
        <td>${whenTag(row.received_at)}</td>
        <td>${canAct ? actionsCell(row) : ''}</td>
      </tr>`,
  );
  const empty = list.keep
    ? 'Nothing waiting. Mail from people who are not contacts shows here after the next sync.'
    : 'This list is off. Turn it on under Outlook connection.';
  const owner = canAct ? 'Your' : `${list.ownerName}'s`;
  return layout(
    'Not logged',
    html`${breadcrumb('Outlook connection', '/me/outlook', 'Not logged')}
    ${pageHeader(
      'Not logged',
      `${owner} private list of mail from people who are not contacts yet. Sender, subject and date only, kept for 14 days.`,
    )}
    ${notice ? html`<p class="notice">${notice}</p>` : ''}
    ${card('Mail from people who are not contacts', table(['From', 'Subject', 'Received', ''], rows, empty))}`,
  );
}
