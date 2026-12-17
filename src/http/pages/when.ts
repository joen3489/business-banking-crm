import {
  dateText,
  recencyText,
  stampText,
  weekdayDateText,
  zoneName,
} from '../../domain/time-format.ts';
import { configuredDateOf } from '../../dates.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';

/** A stored timestamp as "Dec 12, 10:40 AM" in the CRM's time zone, inside a `<time>` element. */
export function whenTag(stamp: string | null | undefined): SafeHtml {
  if (!stamp) {
    return html``;
  }
  return html`<time datetime="${stamp}">${stampText(stamp)}</time>`;
}

/** An ISO date as "Dec 13, 2026" inside a `<time>` element. */
export function dateTag(iso: string | null | undefined): SafeHtml {
  return iso ? html`<time datetime="${iso}">${dateText(iso)}</time>` : html``;
}

/** An ISO date as "Tue Dec 15" inside a `<time>` element, for a due date. */
export function weekdayTag(iso: string | null | undefined): SafeHtml {
  return iso ? html`<time datetime="${iso}">${weekdayDateText(iso)}</time>` : html``;
}

/** The date a timestamp falls on in the CRM's time zone, as a `<time>` date. */
export function dayTag(stamp: string | null | undefined): SafeHtml {
  return stamp ? dateTag(configuredDateOf(stamp)) : html``;
}

/**
 * For lists that show recency: "2 days ago" within the last week, the full date after that. The
 * full time is always in `title`.
 */
export function recencyTag(stamp: string | null | undefined): SafeHtml {
  if (!stamp) {
    return html``;
  }
  const relative = recencyText(stamp);
  const shown = relative ?? dateText(configuredDateOf(stamp));
  return html`<time datetime="${stamp}" title="${stampText(stamp)}">${shown}</time>`;
}

/** "Times are Eastern", for the header of a report or card that lists timestamps. */
export function zoneNote(): SafeHtml {
  return html`<span class="muted zone-note">Times are ${zoneName()}</span>`;
}

/** Past this many days a late date reads "Over 90 days overdue" rather than a long count. */
export const OVERDUE_CAP_DAYS = 90;

/** "3 days overdue", "1 day overdue", or "Over 90 days overdue" once past the cap. */
export function overdueText(daysLate: number): string {
  if (daysLate > OVERDUE_CAP_DAYS) {
    return `Over ${OVERDUE_CAP_DAYS} days overdue`;
  }
  return `${daysLate} ${daysLate === 1 ? 'day' : 'days'} overdue`;
}
