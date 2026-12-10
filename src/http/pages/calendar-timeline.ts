import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';

/**
 * A meeting activity whose every calendar row is cancelled (or deleted by the banker): the
 * timeline shows it struck through. Use in a SELECT over `activities a`.
 */
export const CANCELLED_COLUMN = `(a.kind = 'meeting'
  AND EXISTS (SELECT 1 FROM calendar_events e WHERE e.activity_id = a.id)
  AND NOT EXISTS (SELECT 1 FROM calendar_events e WHERE e.activity_id = a.id AND e.cancelled = 0)
  ) AS cancelled`;

type MeetingRow = { kind: string; origin: string; cancelled: number; occurred_at: string };

/** A synced meeting that has not started and was not cancelled. */
export function isUpcomingMeeting(row: MeetingRow, nowStamp: string): boolean {
  return (
    row.kind === 'meeting' &&
    row.origin === 'outlook' &&
    row.cancelled === 0 &&
    row.occurred_at > nowStamp
  );
}

/** Upcoming meetings under their own heading, soonest first, above the past activity. */
export function timelineList(upcoming: SafeHtml[], past: SafeHtml[], empty: string): SafeHtml {
  if (!upcoming.length && !past.length) {
    return html`<p class="muted">${empty}</p>`;
  }
  const soon = upcoming.length
    ? html`<h3 class="timeline-heading">Upcoming</h3>
        <ol class="timeline">
          ${upcoming}
        </ol>`
    : '';
  const earlier = past.length
    ? html`${upcoming.length ? html`<h3 class="timeline-heading">Past activity</h3>` : ''}
        <ol class="timeline">
          ${past}
        </ol>`
    : '';
  return html`${soon}${earlier}`;
}
