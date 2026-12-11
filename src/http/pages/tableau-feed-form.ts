import { isSensitiveHeader } from '../../import/mappings.ts';
import { FACT_KINDS } from '../../tableau/values.ts';
import { KEY_KINDS, KEY_KIND_LABELS } from '../../tableau/feeds.ts';
import type { ColumnRow, FeedRow } from '../../tableau/feeds.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { card } from './layout-widgets.ts';
import { checkboxField, postForm, selectField, textAreaField, textField } from './widgets.ts';

const KIND_LABELS = {
  money: 'Money',
  number: 'Number',
  percent: 'Percent',
  text: 'Text',
  date: 'Date',
} as const;

export type FeedFormSpec = {
  action: string;
  button: string;
  headers: string[];
  columns: ColumnRow[];
  feed?: FeedRow;
  name: string;
  /** Hidden values a new feed carries from the picker (view id, name, workbook, path). */
  carried?: Record<string, string>;
};

function columnRow(header: string, index: number, mine: ColumnRow | undefined): SafeHtml {
  const keep = isSensitiveHeader(header)
    ? html`<td>Never kept</td>`
    : html`<td>
        <input
          type="checkbox"
          name="keep_${index}"
          ${mine ? 'checked' : ''}
          aria-label="Keep ${header}"
        />
      </td>`;
  const kinds = FACT_KINDS.map(
    (kind) =>
      html`<option value="${kind}" ${mine?.kind === kind ? 'selected' : ''}>
        ${KIND_LABELS[kind]}
      </option>`,
  );
  const shown = !mine || mine.show_company === 1;
  const inReports = !mine || mine.show_reports === 1;
  return html`<tr>
    <td>${header}<input type="hidden" name="source_${index}" value="${header}" /></td>
    ${keep}
    <td>
      <input
        name="label_${index}"
        value="${mine?.label ?? header}"
        maxlength="60"
        aria-label="Label for ${header}"
      />
    </td>
    <td>
      <select name="kind_${index}" aria-label="Kind of ${header}">
        ${kinds}
      </select>
    </td>
    <td>
      <input
        type="checkbox"
        name="company_${index}"
        ${shown ? 'checked' : ''}
        aria-label="Show ${header} on the company page"
      />
    </td>
    <td>
      <input
        type="checkbox"
        name="reports_${index}"
        ${inReports ? 'checked' : ''}
        aria-label="Use ${header} in reports"
      />
    </td>
  </tr>`;
}

function columnTable(spec: FeedFormSpec): SafeHtml {
  const kept = new Map(spec.columns.map((column) => [column.source_name, column]));
  const rows = spec.headers.map((header, index) => columnRow(header, index, kept.get(header)));
  return html`<table>
      <thead>
        <tr>
          <th>Report column</th>
          <th>Keep</th>
          <th>Label</th>
          <th>Kind</th>
          <th>On company page</th>
          <th>In reports</th>
        </tr>
      </thead>
      <tbody>
        ${rows}
      </tbody>
    </table>
    <input type="hidden" name="columnCount" value="${spec.headers.length}" />`;
}

function columnSelect(
  label: string,
  name: string,
  headers: string[],
  value: string | null,
  optional = true,
) {
  const options = headers.map((header) => [header, header] as const);
  return selectField(label, name, options, value ?? '', optional ? 'None' : undefined);
}

/** Which kept money column the meeting prep sheet counts as deposits with us. */
function depositsField(spec: FeedFormSpec): SafeHtml {
  const marked = spec.columns.find((column) => column.is_deposits === 1);
  return columnSelect(
    'Deposits column (meeting prep sheet)',
    'depositsColumn',
    spec.headers,
    marked?.source_name ?? null,
  );
}

function filterText(feed?: FeedRow): string {
  const filters = JSON.parse(feed?.filters ?? '[]') as { field: string; value: string }[];
  return filters.map((filter) => `${filter.field}=${filter.value}`).join('\n');
}

function keyFields(spec: FeedFormSpec): SafeHtml {
  const { feed, headers } = spec;
  if (feed) {
    return html`<p>
      Key: <strong>${feed.key_column}</strong> (${KEY_KIND_LABELS[feed.key_kind]}). A feed keeps its
      key; make a new feed to change it.
    </p>`;
  }
  const kinds = KEY_KINDS.map((kind) => [kind, KEY_KIND_LABELS[kind]] as const);
  return html`${columnSelect('Key column', 'keyColumn', headers, headers[0] ?? '', false)}
  ${selectField('The key is a', 'keyKind', kinds, 'member_number')}`;
}

function managerFields(spec: FeedFormSpec): SafeHtml[] {
  const { feed, headers } = spec;
  const roles = [
    ['rm_source', 'Official relationship manager source (Tableau wins)'],
    ['info', 'Information only'],
  ] as const;
  const holds = [
    ['member_number', 'Member number'],
    ['loan_number', 'Loan number'],
  ] as const;
  return [
    columnSelect(
      'Link column (tax ID and account feeds)',
      'linkColumn',
      headers,
      feed?.link_column ?? null,
    ),
    selectField(
      'The link column holds a',
      'linkKind',
      [...holds],
      feed?.link_kind ?? 'member_number',
    ),
    columnSelect('Relationship manager column', 'rmColumn', headers, feed?.rm_column ?? null),
    selectField('Role', 'role', [...roles], feed?.role ?? 'info'),
    checkboxField('Primary source when feeds disagree', 'isPrimary', feed?.is_primary === 1),
  ];
}

function scheduleFields(feed?: FeedRow): SafeHtml[] {
  return [
    textAreaField(
      'Report filters, one per line as Field=Value',
      'filters',
      filterText(feed),
      1000,
      3,
    ),
    checkboxField('Sync every day', 'syncDaily', feed ? feed.sync_daily === 1 : true),
    textField('At (local time)', 'syncTime', feed?.sync_time ?? '06:15', { type: 'time', max: 5 }),
    checkboxField('Skip weekends and holidays', 'skipNonWorking', feed?.skip_non_working === 1),
    ...(feed ? [checkboxField('Feed is active', 'active', feed.active === 1)] : []),
  ];
}

/** The feed form: the report's columns to read and keep, the role, the filters and the schedule. */
export function feedForm(spec: FeedFormSpec): SafeHtml {
  const carried = Object.entries(spec.carried ?? {}).map(
    ([name, value]) => html`<input type="hidden" name="${name}" value="${value}" />`,
  );
  const fields = [
    textField('Feed name', 'name', spec.name, { required: true, max: 80 }),
    ...carried,
    keyFields(spec),
    ...managerFields(spec),
    ...scheduleFields(spec.feed),
    depositsField(spec),
    columnTable(spec),
  ];
  return card('Feed', postForm(spec.action, spec.button, fields, spec.feed?.version));
}
