import type { DatabaseSync } from 'node:sqlite';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { card, listCard, pageHeader } from './layout-widgets.ts';
import { dateField, postForm, table, textField } from './widgets.ts';

type HolidayRow = { id: string; on_date: string; name: string; version: number };

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function weekdayName(date: string): string {
  return WEEKDAYS[new Date(`${date}T12:00:00Z`).getUTCDay()]!;
}

function holidayRow(row: HolidayRow): SafeHtml {
  const remove = postForm(
    `/admin/holidays/${encodeURIComponent(row.id)}/remove`,
    'Remove',
    [],
    row.version,
    { variant: 'danger', small: true },
  );
  return html`<tr>
    <td>${row.on_date}</td>
    <td>${weekdayName(row.on_date)}</td>
    <td>${row.name}</td>
    <td>${remove}</td>
  </tr>`;
}

function federalButtons(today: string): SafeHtml {
  const year = Number(today.slice(0, 4));
  const button = (value: number) =>
    html`${postForm('/admin/holidays/federal', `Add US Federal Reserve holidays for ${value}`, [
      html`<input type="hidden" name="year" value="${String(value)}" />`,
    ])}`;
  return html`<div class="actions">${button(year)} ${button(year + 1)}</div>`;
}

/** The holiday calendar sequences skip, with one-click Federal Reserve holidays for this and next year. */
export function holidaysPage(db: DatabaseSync, today: string): SafeHtml {
  const rows = db
    .prepare('SELECT id, on_date, name, version FROM holidays ORDER BY on_date')
    .all() as HolidayRow[];
  const add = postForm('/admin/holidays', 'Add holiday', [
    dateField('Date', 'date', '', true),
    textField('Name', 'name', '', { required: true, max: 120 }),
  ]);
  return layout(
    'Holidays',
    html`${pageHeader(
      'Holidays',
      'Sequences skip these dates, like weekends, when they count business days.',
    )}
    ${card('Add holidays', html`${federalButtons(today)}${add}`)}
    ${listCard(table(['Date', 'Day', 'Name', ''], rows.map(holidayRow), 'No holidays yet.'))}`,
  );
}
