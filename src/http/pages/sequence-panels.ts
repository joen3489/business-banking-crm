import { SIGHT_CHECKED } from '../../auth/scope.ts';
import { whenTag } from './when.ts';
import { html } from '../html.ts';
import { card } from './layout-widgets.ts';
import { dueTodayCount, enrollmentsOfContact } from './sequence-data.ts';
import { PREVIEW_ACTION, hiddenInput, dealEnrollForm, enrollForm } from './sequence-enroll.ts';
import { statusCell, stepCell } from './sequence-enrollments.ts';
import { sequencePath } from './sequences.ts';
import type { RecordPanel, TodaySection } from './panels.ts';
import { addDetails, emptyRow } from './record-layout.ts';
import { table } from './widgets.ts';

/** Sequences a contact is in or was in, and the one-click enroll when sending is on. */
export const contactSequencePanel: RecordPanel = (db, actor, id, extras) => {
  const enroll = extras?.sequencesOn ? enrollForm(db, actor, [hiddenInput('contactId', id)]) : '';
  const rows = enrollmentsOfContact(db, actor, id).map(
    (row) =>
      html`<tr>
        <td><a href="${sequencePath(row.sequence_id)}">${row.sequence_name}</a></td>
        <td>${statusCell(row)}</td>
        <td>${stepCell(row)}</td>
        <td>${row.status === 'active' && row.next_send_at ? whenTag(row.next_send_at) : ''}</td>
      </tr>`,
  );
  if (rows.length === 0) {
    return enroll ? emptyRow('Not in a sequence', enroll) : '';
  }
  const body = table(['Sequence', 'Status', 'Progress', 'Next send'], rows, 'Not in a sequence.');
  return card('Sequences', html`${body}${enroll}`);
};

/** Enroll the people on a deal. */
export const dealSequencePanel: RecordPanel = (db, actor, id, extras) => {
  if (!extras?.sequencesOn) {
    return '';
  }
  const people = db
    .prepare(
      `SELECT ${SIGHT_CHECKED} DISTINCT c.id, c.display_name AS name FROM contacts c
       WHERE c.archived_at IS NULL AND (c.id = (SELECT primary_contact_id FROM deals WHERE id = ?)
         OR c.id IN (SELECT contact_id FROM deal_contacts WHERE deal_id = ?))
       ORDER BY c.display_name COLLATE NOCASE`,
    )
    .all(id, id) as { id: string; name: string }[];
  const form = dealEnrollForm(db, actor, id, people);
  if (form.value === '') {
    return '';
  }
  const folded = addDetails({
    id: 'enroll-sequence',
    summary: 'Enroll people on this deal',
    formAction: PREVIEW_ACTION,
    body: form,
  });
  return card('Sequences', folded);
};

/** One quiet line on Today: how many of the banker's sequence emails are due to go today. */
export const sequencesTodaySection: TodaySection = (db, actor, today) => {
  const count = dueTodayCount(db, actor, today);
  return count > 0
    ? html`<p class="sub">
        Sequences sending today: ${count} <a href="/sequences">Open sequences</a>
      </p>`
    : '';
};
