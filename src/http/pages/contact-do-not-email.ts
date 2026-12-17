import type { DatabaseSync } from 'node:sqlite';
import { configuredDateOf } from '../../dates.ts';
import { html, registerSavedNotice } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { contactPath } from '../paths.ts';
import { pill } from './layout-widgets.ts';
import { addDetails, longDate } from './record-layout.ts';
import { postForm, textAreaField } from './widgets.ts';

export const DO_NOT_EMAIL = 'Do not email';

type Flagged = {
  id: string;
  version: number;
  do_not_email_at: string | null;
  do_not_email_by: string | null;
  do_not_email_note: string | null;
};

/** The header pill for a contact who asked not to be emailed. */
export function doNotEmailMarker(contact: { do_not_email_at: string | null }): SafeHtml {
  return contact.do_not_email_at ? pill(DO_NOT_EMAIL, 'bad') : html``;
}

function setterName(db: DatabaseSync, id: string | null): string {
  const row = db.prepare('SELECT display_name FROM users WHERE id = ?').get(id ?? '') as
    { display_name: string } | undefined;
  return row?.display_name ?? 'A colleague';
}

/** Who marked the contact and when, with the note they left. */
export function doNotEmailLine(db: DatabaseSync, contact: Flagged): SafeHtml {
  if (!contact.do_not_email_at) {
    return html``;
  }
  const text = contact.do_not_email_note?.replace(/[.\s]+$/, '');
  const note = text ? html`: ${text}` : html``;
  return html`<p class="sub">
    Marked Do not email by ${setterName(db, contact.do_not_email_by)},
    ${longDate(configuredDateOf(contact.do_not_email_at))}${note}. Sequences stop and skip them, and
    Compose will not send to them. Calls and meetings are not affected.
  </p>`;
}

/** Mark the contact Do not email, or (with a required note) allow email again. */
export function doNotEmailForm(contact: Flagged): SafeHtml {
  const base = contactPath(contact.id);
  if (contact.do_not_email_at) {
    return addDetails({
      id: 'email-allowed',
      summary: 'Allow email again',
      formAction: `${base}/email-allowed`,
      body: postForm(
        `${base}/email-allowed`,
        'Allow email again',
        [textAreaField('Why email is allowed again (required)', 'note', '', 500, 2)],
        contact.version,
      ),
    });
  }
  return addDetails({
    id: 'do-not-email',
    summary: 'Mark Do not email',
    formAction: `${base}/do-not-email`,
    body: postForm(
      `${base}/do-not-email`,
      'Mark Do not email',
      [textAreaField('Note (optional), such as how they asked', 'note', '', 500, 2)],
      contact.version,
    ),
  });
}

registerSavedNotice(
  'do-not-email',
  () =>
    html`<p class="notice" role="status">
      Saved. Marked Do not email. Open sequences for this contact stop before their next send.
    </p>`,
);
registerSavedNotice(
  'email-allowed',
  () => html`<p class="notice" role="status">Saved. Email is allowed again.</p>`,
);
