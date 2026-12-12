import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { SIGHT_CHECKED } from '../../auth/scope.ts';
import { sightOf } from '../../auth/sight.ts';
import { configuredToday } from '../../dates.ts';
import { localInputToUtc } from '../../domain/time-zone.ts';
import { html } from '../html.ts';
import { companyPath } from '../paths.ts';
import type { SafeHtml } from '../html.ts';
import { card } from './layout-widgets.ts';
import { emptyRow } from './record-layout.ts';
import { whenText } from './timeline.ts';
import { linkedRecords } from './timeline-links.ts';
import type { LinkedRecord } from './timeline-links.ts';
import { whenTag } from './when.ts';

const UPCOMING_DAYS = 7;
const DAY_MS = 86_400_000;

export type MeetingRow = { activity_id: string; subject: string | null; start_at: string };

/**
 * The signed-in banker's own meetings: only rows of their own connection, never another banker's.
 * A meeting on their own calendar is theirs whatever team the shared activity was stamped with, so
 * the connection is the check; the records it links to are filtered by sight when drawn.
 */
export function ownMeetings(
  db: DatabaseSync,
  actor: Actor,
  from: Date,
  since: string = from.toISOString(),
): MeetingRow[] {
  const to = new Date(from.getTime() + UPCOMING_DAYS * DAY_MS);
  return ownMeetingsBetween(db, actor, since, to.toISOString());
}

/** The same rows for any window: starting after `after` and at or before `until` (UTC stamps). */
export function ownMeetingsBetween(
  db: DatabaseSync,
  actor: Actor,
  after: string,
  until: string,
): MeetingRow[] {
  return db
    .prepare(
      `SELECT ${SIGHT_CHECKED} e.activity_id, a.subject, e.start_at
       FROM calendar_events e
       JOIN mail_connections c ON c.id = e.connection_id AND c.user_id = ?
       JOIN activities a ON a.id = e.activity_id
       WHERE e.cancelled = 0 AND a.hidden_at IS NULL AND e.start_at > ? AND e.start_at <= ?
       ORDER BY e.start_at, e.id`,
    )
    .all(actor.id, after, until) as MeetingRow[];
}

function linkList(links: LinkedRecord[]): SafeHtml[] {
  return links.map((link) => html`<a href="${link.path}">${link.name}</a> `);
}

/** The meetings of the CRM's today that have started or are still to come, so a morning one can be logged. */
function startOfToday(): string {
  return localInputToUtc(`${configuredToday()}T00:00`);
}

/** The After the meeting sheet for one of the banker's own meetings. */
export function afterMeetingLink(meeting: MeetingRow, label: string, className: string): SafeHtml {
  const href = `/meetings/after?activity=${encodeURIComponent(meeting.activity_id)}`;
  return html`<a class="${className}" href="${href}">${label}</a>`;
}

export function meetingRow(meeting: MeetingRow, links: LinkedRecord[], label = 'Log it'): SafeHtml {
  const mine = links.filter((link) => link.activityId === meeting.activity_id);
  const contacts = mine.filter((link) => link.key === 'contactId');
  const deals = mine.filter((link) => link.key === 'dealId');
  const company = mine.find((link) => link.key === 'companyId');
  const prepPath = company
    ? companyPath(company.recordId, `/prep?meeting=${encodeURIComponent(meeting.activity_id)}`)
    : (deals[0] ?? contacts[0])?.path;
  return html`<li>
    <span class="attention-text"
      ><span class="attention-title">${meeting.subject ?? 'Meeting'}</span>
      <div class="sub">
        ${whenText(meeting.start_at)} ${linkList(contacts)} ${linkList(deals)}
      </div></span
    >
    ${prepPath ? html`<a class="meeting-prep" href="${prepPath}">Prep</a>` : ''}
    ${afterMeetingLink(meeting, label, 'meeting-prep')}
  </li>`;
}

/** Whether the banker's own calendar has been read at least once. */
export function calendarSynced(db: DatabaseSync, actor: Actor): boolean {
  const synced = db
    .prepare('SELECT calendar_synced_at FROM mail_connections WHERE user_id = ?')
    .get(actor.id) as { calendar_synced_at: string | null } | undefined;
  return Boolean(synced?.calendar_synced_at);
}

/** The banker's meetings in the next seven days. Drawn only once their calendar has synced. */
export function upcomingMeetingsSection(db: DatabaseSync, actor: Actor): SafeHtml | '' {
  if (!calendarSynced(db, actor)) {
    return '';
  }
  const meetings = ownMeetings(db, actor, new Date(), startOfToday());
  if (!meetings.length) {
    return emptyRow('Upcoming meetings: none in the next 7 days.');
  }
  const links = linkedRecords(
    db,
    sightOf(db, actor),
    meetings.map((meeting) => meeting.activity_id),
  );
  return card(
    `Upcoming meetings (${meetings.length})`,
    html`<ul class="attention">
      ${meetings.map((meeting) => meetingRow(meeting, links))}
    </ul>`,
  );
}

export type CalendarState = {
  connected_at: string;
  calendar_synced_at: string | null;
  calendar_denied_at: string | null;
  calendar_error: string | null;
};

export const RECONNECT_CALENDAR = 'Reconnect Outlook to turn on calendar';

/** What the connection page says about calendar, or nothing when calendar is not turned on. */
export function calendarCard(state: CalendarState): SafeHtml {
  const denied =
    state.calendar_denied_at !== null && state.calendar_denied_at >= state.connected_at;
  const status = denied
    ? RECONNECT_CALENDAR
    : state.calendar_synced_at
      ? html`Last read ${whenTag(state.calendar_synced_at)}`
      : 'Calendar is read with the next sync.';
  const error =
    !denied && state.calendar_error ? html`<p>Last error: ${state.calendar_error}</p>` : '';
  return card(
    'Calendar',
    html`<p>${status}</p>
      ${error}
      <p>
        Meetings from 30 days back to 60 days ahead are checked at every sync. A meeting with a
        known contact becomes a meeting on their timeline (subject, time, place and who is
        attending). Never stored: the invitation text, online-meeting links, meetings marked private
        or confidential, meetings categorized "CRM private", and meetings with no matching contact
        or only credit union attendees. The CRM cannot change your calendar.
      </p>`,
  );
}
