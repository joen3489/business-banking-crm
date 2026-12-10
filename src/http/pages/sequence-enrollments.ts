import { localTimeText } from '../../domain/time-zone.ts';
import { PAUSE_LABELS, STOP_LABELS } from '../../sequences/rules.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { contactPath } from '../paths.ts';
import { pill } from './layout-widgets.ts';
import type { EnrollmentView } from './sequence-data.ts';
import { postForm, table } from './widgets.ts';

export const enrollmentPath = (id: string, verb: string): string =>
  `/sequences/enrollments/${encodeURIComponent(id)}/${verb}`;

export function statusCell(row: EnrollmentView): SafeHtml {
  if (row.status === 'stopped') {
    return html`${pill(`Stopped: ${STOP_LABELS[row.stop_reason!]}`)}`;
  }
  if (row.status === 'paused') {
    return html`${pill('Paused', 'warn')}
      <div class="sub">${PAUSE_LABELS[row.pause_reason!]}</div>`;
  }
  return row.status === 'completed' ? pill('Completed', 'good') : pill('Active', 'info');
}

export function stepCell(row: EnrollmentView): string {
  const sent = Math.min(row.current_step - 1, row.steps_total);
  return `${sent} of ${row.steps_total} sent`;
}

const hidden = (name: string, value: string) =>
  html`<input type="hidden" name="${name}" value="${value}" />`;

function actions(row: EnrollmentView): SafeHtml {
  if (row.status === 'completed' || row.status === 'stopped') {
    return html``;
  }
  const unenroll = postForm(enrollmentPath(row.id, 'stop'), 'Unenroll', [], row.version, {
    variant: 'danger',
    small: true,
    confirm: true,
  });
  if (row.pause_reason === 'review_send') {
    const answer = (sent: boolean, label: string) =>
      postForm(
        enrollmentPath(row.id, 'resolve'),
        label,
        [hidden('sent', String(sent))],
        row.version,
        { variant: 'secondary', small: true },
      );
    return html`${answer(true, 'It was sent')}${answer(false, 'It was not sent: try again')}${unenroll}`;
  }
  const toggle =
    row.status === 'paused'
      ? postForm(enrollmentPath(row.id, 'resume'), 'Resume', [], row.version, { small: true })
      : postForm(enrollmentPath(row.id, 'pause'), 'Pause', [], row.version, {
          variant: 'secondary',
          small: true,
        });
  return html`${toggle}${unenroll}`;
}

function nextCell(row: EnrollmentView): string {
  return row.status === 'active' && row.next_send_at ? localTimeText(row.next_send_at) : '';
}

/** The enrollments of one sequence, with what each is waiting for and the buttons that apply. */
export function enrollmentTable(rows: EnrollmentView[]): SafeHtml {
  const body = rows.map(
    (row) =>
      html`<tr>
        <td>
          <a href="${contactPath(row.contact_id)}">${row.contact_name}</a>
          <div class="sub">
            ${row.email} ${row.email_bounced ? pill('Email bounced', 'warn') : ''}
          </div>
        </td>
        <td>${row.sender_name}</td>
        <td>${statusCell(row)}</td>
        <td>${stepCell(row)}</td>
        <td>${nextCell(row)}</td>
        <td>${actions(row)}</td>
      </tr>`,
  );
  const headers = ['Contact', 'Sender', 'Status', 'Progress', 'Next send', ''];
  return table(headers, body, 'Nobody is enrolled.');
}
