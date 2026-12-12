import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { SIGHT_CHECKED, visibleSql } from '../../auth/scope.ts';
import { sightOf } from '../../auth/sight.ts';
import { configuredToday, todayIn } from '../../dates.ts';
import { localInputToUtc } from '../../domain/time-zone.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { calendarSynced, meetingRow, ownMeetingsBetween } from './calendar.ts';
import type { MeetingRow } from './calendar.ts';
import { card, pageHeader } from './layout-widgets.ts';
import { emptyRow } from './record-layout.ts';
import { linkedRecords } from './timeline-links.ts';

const DAY_MS = 86_400_000;

function addDays(iso: string, days: number): string {
  return todayIn('UTC', new Date(Date.parse(`${iso}T00:00:00Z`) + days * DAY_MS));
}

/** The local Monday on or before a date. */
function mondayOf(iso: string): string {
  const weekday = new Date(`${iso}T00:00:00Z`).getUTCDay();
  return addDays(iso, -((weekday + 6) % 7));
}

/** Calendar meetings on the viewer's own connection, and meetings they logged themselves. */
function meetingsBetween(db: DatabaseSync, actor: Actor, from: string, to: string): MeetingRow[] {
  const sight = sightOf(db, actor);
  const own = db
    .prepare(
      `SELECT a.id AS activity_id, a.subject, a.occurred_at AS start_at FROM activities a
       WHERE a.kind = 'meeting' AND a.created_by = ? AND a.hidden_at IS NULL
         AND a.occurred_at > ? AND a.occurred_at <= ? AND ${visibleSql(sight, 'activities', 'a')}
         AND NOT EXISTS (SELECT ${SIGHT_CHECKED} 1 FROM calendar_events e WHERE e.activity_id = a.id)`,
    )
    .all(actor.id, from, to) as MeetingRow[];
  return [...ownMeetingsBetween(db, actor, from, to), ...own].sort((left, right) =>
    left.start_at.localeCompare(right.start_at),
  );
}

function weekCard(title: string, meetings: MeetingRow[], links: ReturnType<typeof linkedRecords>) {
  if (meetings.length === 0) {
    return emptyRow(`${title}: no meetings.`);
  }
  return card(
    `${title} (${meetings.length})`,
    html`<ul class="attention">
      ${meetings.map((meeting) => meetingRow(meeting, links, 'After the meeting'))}
    </ul>`,
  );
}

function calendarNote(db: DatabaseSync, actor: Actor): SafeHtml | '' {
  return calendarSynced(db, actor)
    ? ''
    : html`<p class="muted">
        Your Outlook calendar has not been read yet. <a href="/me/outlook">Outlook connection</a>
      </p>`;
}

/**
 * The viewer's own meetings for this week and next, Monday to Sunday: calendar meetings from their
 * own connection only, and meetings they logged themselves. Another banker's calendar never shows.
 */
export function meetingsPage(db: DatabaseSync, actor: Actor): SafeHtml {
  const monday = mondayOf(configuredToday());
  const edge = (offset: number) => localInputToUtc(`${addDays(monday, offset)}T00:00`);
  const meetings = meetingsBetween(db, actor, edge(0), edge(14));
  const links = linkedRecords(
    db,
    sightOf(db, actor),
    meetings.map((meeting) => meeting.activity_id),
  );
  const split = edge(7);
  const thisWeek = meetings.filter((meeting) => meeting.start_at <= split);
  const nextWeek = meetings.filter((meeting) => meeting.start_at > split);
  return layout(
    'Meetings',
    html`${pageHeader('Meetings', 'Your own meetings this week and next.')}
    ${calendarNote(db, actor)}${weekCard('This week', thisWeek, links)}${weekCard('Next week', nextWeek, links)}`,
  );
}
