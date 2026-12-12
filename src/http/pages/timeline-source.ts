import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';

const EXCERPT_LENGTH = 240;

/** A timeline entry's text: short in full, long cut with a "more" fold. */
export function bodyBlock(body: string | null): SafeHtml | '' {
  if (!body) {
    return '';
  }
  if (body.length <= EXCERPT_LENGTH) {
    return html`<p class="timeline-body">${body}</p>`;
  }
  return html`<p class="timeline-body">${body.slice(0, EXCERPT_LENGTH)}…</p>
    <details class="timeline-more">
      <summary>more</summary>
      <p class="timeline-body">${body}</p>
    </details>`;
}

/** The small marker on history that came in from a HubSpot file, which keeps its own date and author. */
export const IMPORTED_FROM = 'Imported from HubSpot';

/** Email the CRM sent and logged itself, as opposed to mail the Outlook sync logged. */
export const CRM_SENT_COLUMN = `EXISTS (SELECT 1 FROM audit_log g WHERE g.record_type = 'activity'
  AND g.record_id = a.id AND g.command = 'email.logSent') AS crm_sent`;

/** Where a logged activity came from, in words; empty for plain manual entries. */
export function sourceLabel(row: {
  kind: string;
  origin: string;
  crm_sent: number;
}): string | null {
  if (row.kind === 'email' && row.crm_sent) {
    return 'Sent from the CRM';
  }
  if (row.origin !== 'outlook') {
    return null;
  }
  return row.kind === 'meeting' ? 'From Outlook calendar' : 'Logged from Outlook';
}

/** Who made an entry: the person, or for mail and calendar sync the Outlook feed in words. */
export function authorLabel(row: {
  kind: string;
  author: string | null;
  created_by: string;
}): string {
  if (row.author) {
    return row.author;
  }
  if (row.created_by.startsWith('system:mail')) {
    return row.kind === 'meeting' ? 'From your Outlook calendar' : 'From your Outlook mail';
  }
  return row.created_by;
}
