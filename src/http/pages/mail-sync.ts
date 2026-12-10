import type { DatabaseSync } from 'node:sqlite';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { card } from './layout-widgets.ts';
import { postForm, table, textField } from './widgets.ts';

const SKIP_LABELS: Record<string, string> = {
  draft: 'Drafts',
  invitation: 'Calendar invitations',
  private: 'Marked CRM private',
  excluded: 'Excluded address or domain',
  sensitive: 'Account, routing, Social Security or birth date',
  no_contact: 'No matching contact',
  bounce: 'Delivery failure reports',
  internal_only: 'Only credit union addresses',
  malformed: 'Messages Outlook sent in an unreadable form',
  event_private: 'Meetings marked private or confidential',
  event_crm_private: 'Meetings marked CRM private',
  event_excluded: 'Meetings with an excluded address or domain',
  event_sensitive: 'Meetings with account, routing or Social Security numbers',
  event_internal: 'Meetings with only credit union attendees',
  event_no_contact: 'Meetings with no matching contact',
};

export const SYNC_NOTICES: Record<string, string> = {
  synced: 'Sync finished.',
  busy: 'A sync is already running. Try again in a minute.',
  'not-due': 'The next sync is not due yet. It will run on its own.',
  paused: 'Outlook connection is paused.',
  throttled: 'Microsoft asked us to slow down. Sync will resume on its own.',
  reconnect: 'Reconnect your Outlook mailbox to continue.',
  failed: 'The sync did not finish. The last error is shown below.',
};

/** The stored pause reasons, in words a banker can act on. Other reasons (an admin's) show as typed. */
const PAUSE_REASONS: Record<string, string> = {
  'Reconnect needed': 'Microsoft no longer accepts the saved sign-in, so you need to reconnect',
  'Stored token unreadable': 'the saved sign-in could not be read, so you need to reconnect',
  'User disabled': 'your CRM account was disabled',
};

/** The notice for a sync outcome; a paused one names why, so nobody has to scroll to find out. */
export function syncNotice(outcome: string, pausedReason: string | null): string | undefined {
  const notice = SYNC_NOTICES[outcome];
  if (outcome !== 'paused' || !pausedReason) {
    return notice;
  }
  const reason = PAUSE_REASONS[pausedReason] ?? pausedReason.replace(/[.\s]+$/, '');
  return `Outlook connection is paused: ${reason}. Reconnect to resume.`;
}

const WINDOW_DAYS = 14;

/** Counts only, by reason, for the last 14 days (today included). */
export function skipCounts(db: DatabaseSync, connectionId: string, today: string) {
  const first = new Date(Date.parse(`${today}T00:00:00Z`) - (WINDOW_DAYS - 1) * 86_400_000)
    .toISOString()
    .slice(0, 10);
  return db
    .prepare(
      `SELECT reason, sum(count) AS total FROM mail_skip_counts
       WHERE connection_id = ? AND day >= ? GROUP BY reason ORDER BY reason`,
    )
    .all(connectionId, first) as { reason: string; total: number }[];
}

export function syncCard(canSync: boolean): SafeHtml {
  const button = canSync ? postForm('/me/outlook/sync', 'Sync now', []) : '';
  return card(
    'Sync',
    html`<p>Mail is checked every five minutes. Use Sync now to check right away.</p>
      ${button}`,
  );
}

export function skipCard(db: DatabaseSync, connectionId: string, today: string): SafeHtml {
  const rows = skipCounts(db, connectionId, today).map(
    (row) =>
      html`<tr>
        <td>${SKIP_LABELS[row.reason] ?? row.reason}</td>
        <td>${row.total}</td>
      </tr>`,
  );
  return card(
    'Left out in the last 14 days',
    html`<p>Counts only. Nothing about these messages is kept.</p>
      ${table(['Reason', 'Count'], rows, 'Nothing has been left out.', [2])}`,
  );
}

type ExclusionRow = { id: string; kind: string; value: string };

export function exclusionCard(db: DatabaseSync, userId: string, canEdit: boolean): SafeHtml {
  const exclusions = db
    .prepare('SELECT id, kind, value FROM mail_exclusions WHERE user_id = ? ORDER BY kind, value')
    .all(userId) as ExclusionRow[];
  const rows = exclusions.map(
    (row) =>
      html`<tr>
        <td>${row.value}</td>
        <td>${row.kind === 'domain' ? 'Domain' : 'Address'}</td>
        <td>
          ${
            canEdit
              ? postForm(
                  `/me/outlook/exclusions/${encodeURIComponent(row.id)}/remove`,
                  'Remove',
                  [],
                )
              : ''
          }
        </td>
      </tr>`,
  );
  const add = canEdit
    ? postForm('/me/outlook/exclusions', 'Exclude', [
        textField('Address or domain', 'value', '', { required: true, max: 320 }),
      ])
    : '';
  return card(
    'Never log mail with',
    html`${table(['Excluded', 'Kind', ''], rows, 'No exclusions.')} ${add}`,
  );
}
