import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { sightOf } from '../../auth/sight.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath } from '../paths.ts';
import { afterMeetingLink, calendarSynced, ownMeetings } from './calendar.ts';
import { card } from './layout-widgets.ts';
import { whenText } from './timeline.ts';
import { linkedRecords } from './timeline-links.ts';

/**
 * The banker's next meeting as one card, for the top of Today on the phone: when, what, with which
 * company, a Prep link when a company is linked and a link to the log form on that record.
 */
export function nextMeetingSection(db: DatabaseSync, actor: Actor): SafeHtml | '' {
  if (!calendarSynced(db, actor)) {
    return '';
  }
  const next = ownMeetings(db, actor, new Date())[0];
  if (!next) {
    return '';
  }
  const links = linkedRecords(db, sightOf(db, actor), [next.activity_id]);
  const company = links.find((link) => link.key === 'companyId');
  const record = company ?? links.find((link) => link.key === 'dealId' || link.key === 'contactId');
  const prep = company
    ? html`<a
        class="button"
        href="${companyPath(company.recordId, `/prep?meeting=${encodeURIComponent(next.activity_id)}`)}"
        >Prep</a
      >`
    : '';
  const log = record ? afterMeetingLink(next, 'Log it', 'button') : '';
  return card(
    'Next meeting',
    html`<div class="next-meeting">
      <div class="next-meeting-time">${whenText(next.start_at)}</div>
      <div class="next-meeting-title">${next.subject ?? 'Meeting'}</div>
      ${company ? html`<a href="${company.path}">${company.name}</a>` : ''}
      <div class="next-meeting-actions">${prep} ${log}</div>
    </div>`,
  );
}

/** One line in place of today's meetings while the person's Outlook calendar has not been read. */
export function connectOutlookSection(db: DatabaseSync, actor: Actor): SafeHtml | '' {
  if (calendarSynced(db, actor)) {
    return '';
  }
  return html`<p class="sub today-outlook">
    <a href="/me/outlook">Connect Outlook</a> to see today's meetings here.
  </p>`;
}
