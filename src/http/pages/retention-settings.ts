import type { DatabaseSync } from 'node:sqlite';
import { activitiesPastPeriod, auditPastPeriod, loadRetention } from '../../domain/retention.ts';
import type { PastPeriod } from '../../domain/retention.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { card } from './layout-widgets.ts';
import { checkboxField, postForm, selectField } from './widgets.ts';
import type { Option } from './widgets.ts';
import { dayTag } from './when.ts';

const UNTIL_IT = 'Keep until deleted by IT';
const CHOICES = [1, 3, 6, 12, 18, 24, 36, 48, 60, 72, 84, 96, 120, 180, 240];

function periodText(months: number): string {
  if (months % 12 === 0) {
    const years = months / 12;
    return years === 1 ? '1 year (12 months)' : `${years} years (${months} months)`;
  }
  return months === 1 ? '1 month' : `${months} months`;
}

/** "Keep until deleted by IT", then the month choices from `min`, with the saved value always offered. */
function periodOptions(min: number, saved: number | null): Option[] {
  const values = CHOICES.filter((months) => months >= min);
  if (saved !== null && !values.includes(saved)) {
    values.push(saved);
    values.sort((left, right) => left - right);
  }
  return [['', UNTIL_IT], ...values.map((months) => [String(months), periodText(months)] as const)];
}

function pastLine(label: string, past: PastPeriod | null): SafeHtml {
  if (past === null) {
    return html`<li>${label}: kept until deleted by IT.</li>`;
  }
  if (past.count === 0) {
    return html`<li>${label}: nothing is past its period.</li>`;
  }
  return html`<li>
    ${label}: <strong>${past.count}</strong> past their period, the oldest from
    ${dayTag(past.oldest)}. The CRM never deletes these; ask IT to.
  </li>`;
}

function scheduleForm(db: DatabaseSync): SafeHtml {
  const schedule = loadRetention(db);
  return postForm(
    '/admin/retention',
    'Save retention schedule',
    [
      selectField(
        'Audit log (at least 12 months)',
        'auditLogMonths',
        periodOptions(12, schedule.auditLogMonths),
        String(schedule.auditLogMonths ?? ''),
      ),
      selectField(
        'Activities and notes',
        'activitiesMonths',
        periodOptions(1, schedule.activitiesMonths),
        String(schedule.activitiesMonths ?? ''),
      ),
      selectField(
        'Logged mail text',
        'loggedMailMonths',
        periodOptions(1, schedule.loggedMailMonths),
        String(schedule.loggedMailMonths ?? ''),
      ),
      checkboxField(
        'Keep record views until deleted by IT (instead of the days set above)',
        'recordViewsUntilIt',
        schedule.recordViewsUntilIt,
      ),
    ],
    schedule.version,
    { grid: false },
  );
}

/** The retention schedule on `/admin/access`: the periods, what housekeeping does, what IT must do. */
export function retentionCard(db: DatabaseSync, now: string): SafeHtml {
  return card(
    'Retention schedule',
    html`<p class="muted">
        How long each kind of data is kept. Every change is in the audit report. The daily
        housekeeping deletes the text of logged mail and old record views past their period; it
        never deletes the audit log, activities or notes.
      </p>
      ${scheduleForm(db)}
      <h3>Past their period</h3>
      <ul>
        ${pastLine('Audit log entries', auditPastPeriod(db, now))}
        ${pastLine('Activities and notes', activitiesPastPeriod(db, now))}
      </ul>
      <h3>Set by the CRM</h3>
      <ul>
        <li>Not-logged mail lists: 14 days, and at once when the mailbox is disconnected.</li>
        <li>
          Import files: an uploaded file 24 hours (or at a clean commit), batch reports and
          failed-row files 7 days.
        </li>
      </ul>
      <p class="muted">These are shorter than any period above, so they are not settings.</p>`,
  );
}
