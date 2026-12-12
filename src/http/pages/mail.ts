import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { card, listCard, pageHeader, pill, words } from './layout-widgets.ts';
import type { Tone } from './layout-widgets.ts';
import { calendarCard } from './calendar.ts';
import type { CalendarState } from './calendar.ts';
import { exclusionCard, skipCard, syncCard } from './mail-sync.ts';
import { postForm, table } from './widgets.ts';
import { unloggedSettingCard } from './mail-unlogged.ts';
import { unloggedCount } from '../../mail/unlogged.ts';
import { whenTag } from './when.ts';
import { utcToday } from '../../dates.ts';

export type ConnectionView = {
  id: string;
  user_id: string;
  display_name: string;
  mailbox: string;
  status: string;
  paused_reason: string | null;
  connected_at: string;
  last_success_at: string | null;
  last_error: string | null;
  keep_unlogged: number;
} & CalendarState;

const STATUS_TONES: Record<string, Tone> = {
  active: 'good',
  paused: 'warn',
  disconnected: 'neutral',
};

function when(value: string | null): SafeHtml | string {
  return value ? whenTag(value) : 'Never';
}

/** Never selects `mail_tokens`: a page cannot show what it never reads. */
export function connectionFor(db: DatabaseSync, userId: string): ConnectionView | undefined {
  return db
    .prepare(
      `SELECT c.id, c.user_id, u.display_name, c.mailbox, c.status, c.paused_reason,
              c.connected_at, c.last_success_at, c.last_error, c.calendar_synced_at,
              c.calendar_denied_at, c.calendar_error, c.keep_unlogged
       FROM mail_connections c JOIN users u ON u.id = c.user_id WHERE c.user_id = ?`,
    )
    .get(userId) as ConnectionView | undefined;
}

const RULES = html`<ul class="outlook-rules">
  <li>
    Only email between you and an outside address that exactly matches one contact's email is
    logged. It appears on that contact's timeline and on the companies and open deal they belong to.
  </li>
  <li>
    Never stored: mail with no matching contact (unless you turn on the private list below, which
    keeps only the sender, subject and date for 14 days), drafts, calendar invitations, mail you
    categorize as "CRM private", addresses and domains you exclude, and anything mentioning an
    account or routing number, a Social Security number or a date of birth.
  </li>
  <li>
    The CRM never changes or deletes anything in your mailbox. It sends only when you press Send or
    enroll a contact in a sequence, and only when your administrator has turned sending on.
  </li>
  <li>You can disconnect at any time. That deletes the saved sign-in and stops logging.</li>
</ul>`;

const ADMIN_NOTE = html`<p class="muted">
  Files, calendar and sending are turned on by your administrator.
</p>`;

function rulesCard(filesOn: boolean): SafeHtml {
  return card('What is logged', html`${RULES}${filesOn ? '' : ADMIN_NOTE}`);
}

function details(connection: ConnectionView): SafeHtml {
  const status = connection.status;
  const note =
    status === 'paused' && connection.paused_reason
      ? html`<dt>Paused</dt>
          <dd>${connection.paused_reason}</dd>`
      : '';
  const error = connection.last_error
    ? html`<dt>Last error</dt>
        <dd>${connection.last_error}</dd>`
    : '';
  return html`<dl class="outlook-facts">
    <dt>Status</dt>
    <dd>${pill(words(status), STATUS_TONES[status] ?? 'neutral')}</dd>
    <dt>Mailbox</dt>
    <dd>${connection.mailbox}</dd>
    <dt>Connected</dt>
    <dd>${when(connection.connected_at)}</dd>
    <dt>Last successful sync</dt>
    <dd>${when(connection.last_success_at)}</dd>
    ${note} ${error}
  </dl>`;
}

function buttons(connection: ConnectionView | undefined, available: boolean): SafeHtml {
  const connected = connection !== undefined && connection.status !== 'disconnected';
  const label = connected ? 'Reconnect' : 'Connect Outlook';
  const connect = available
    ? postForm('/me/outlook/connect', label, [])
    : html`<p>${'Outlook connection is not available on this server.'}</p>`;
  const disconnect = connected ? postForm('/me/outlook/disconnect', 'Disconnect', []) : '';
  return html`<div class="actions">${connect} ${disconnect}</div>`;
}

function calendarSection(connection: ConnectionView | undefined, on: boolean): SafeHtml | '' {
  return on && connection && connection.status !== 'disconnected' ? calendarCard(connection) : '';
}

function unloggedSection(
  db: DatabaseSync,
  connection: ConnectionView | undefined,
  canEdit: boolean,
): SafeHtml | '' {
  if (!connection || connection.status === 'disconnected') {
    return '';
  }
  const keep = connection.keep_unlogged === 1;
  return unloggedSettingCard(keep, keep ? unloggedCount(db, connection.id) : 0, canEdit);
}

/** The signed-in user's own connection and nobody else's. */
export function outlookPage(
  db: DatabaseSync,
  actor: Actor,
  available: boolean,
  notice: string | undefined,
  calendar: boolean,
  filesOn: boolean,
): SafeHtml {
  const connection = connectionFor(db, actor.id);
  const canConnect = actor.role !== 'analyst';
  const state =
    connection && connection.status !== 'disconnected'
      ? details(connection)
      : html`<p>Your Outlook mailbox is not connected.</p>`;
  return layout(
    'Outlook connection',
    html`${pageHeader('Outlook connection', 'Log email with your contacts on their timelines.')}
    ${notice ? html`<p class="notice">${notice}</p>` : ''}
    ${card('Your connection', html`${state}${canConnect ? buttons(connection, available) : ''}`)}
    ${connection?.status === 'active' ? syncCard(canConnect && available) : ''}
    ${calendarSection(connection, calendar)}
    ${connection ? skipCard(db, connection.id, utcToday()) : ''}
    ${unloggedSection(db, connection, canConnect)} ${exclusionCard(db, actor.id, canConnect)}
    ${rulesCard(filesOn)}`,
  );
}

/** Every banker's connection: status and times only. No tokens and no message content. */
export function adminOutlookPage(db: DatabaseSync): SafeHtml {
  const rows = db
    .prepare(
      `SELECT c.id, c.user_id, u.display_name, c.mailbox, c.status, c.paused_reason,
              c.connected_at, c.last_success_at, c.last_error, c.keep_unlogged
       FROM mail_connections c JOIN users u ON u.id = c.user_id
       ORDER BY u.display_name COLLATE NOCASE, c.id`,
    )
    .all() as ConnectionView[];
  const lines = rows.map(
    (row) =>
      html`<tr>
        <td>${row.display_name}</td>
        <td>${row.mailbox}</td>
        <td>${pill(words(row.status), STATUS_TONES[row.status] ?? 'neutral')}</td>
        <td>${row.paused_reason ?? ''}</td>
        <td>${when(row.last_success_at)}</td>
        <td>${row.last_error ?? ''}</td>
        <td>
          ${row.keep_unlogged === 1 ? html`<a href="/me/outlook/not-logged?connection=${encodeURIComponent(row.id)}">Open</a>` : ''}
        </td>
      </tr>`,
  );
  const headers = [
    'Banker',
    'Mailbox',
    'Status',
    'Paused reason',
    'Last success',
    'Last error',
    'Not logged list',
  ];
  return layout(
    'Outlook connections',
    html`${pageHeader('Outlook connections', 'Status only. Tokens and message content are never shown here.')}
    ${listCard(table(headers, lines, 'Nobody has connected Outlook yet.'))}`,
  );
}
