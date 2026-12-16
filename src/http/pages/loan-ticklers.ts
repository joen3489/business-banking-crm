import type { DatabaseSync } from 'node:sqlite';
import { SIGHT_CHECKED } from '../../auth/scope.ts';
import { TICKLER_KINDS, labelOf } from '../../domain/vocab.ts';
import { html, registerSavedNotice } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { loanPath } from '../paths.ts';
import { card } from './layout-widgets.ts';
import { daysPill } from './loan-dates.ts';
import { addDetails } from './record-layout.ts';
import { dateField, postForm, selectField, table, textField, vocabOptions } from './widgets.ts';
import type { Option } from './widgets.ts';
import { dateTag } from './when.ts';

registerSavedNotice('tickler', () => html`<p class="notice" role="status">Tickler added.</p>`);
registerSavedNotice(
  'received',
  () => html`<p class="notice" role="status">Marked received. Recurring ticklers moved on.</p>`,
);
registerSavedNotice(
  'unticklered',
  () => html`<p class="notice" role="status">Tickler removed.</p>`,
);

const FREQUENCIES: Option[] = [
  ['once', 'Once'],
  ['monthly', 'Monthly'],
  ['quarterly', 'Quarterly'],
  ['annual', 'Annual'],
];

type TicklerRow = {
  id: string;
  version: number;
  kind: string;
  frequency: string;
  next_due_on: string | null;
  last_received_on: string | null;
  note: string | null;
};

type TicklerView = { loanId: string; today: string; writable: boolean };

/** The loan's ticklers, overdue and soonest first, received one-time ones last. */
function ticklerRows(db: DatabaseSync, loanId: string): TicklerRow[] {
  return db
    .prepare(
      `SELECT ${SIGHT_CHECKED} id, version, kind, frequency, next_due_on, last_received_on, note
       FROM loan_ticklers WHERE loan_id = ?
       ORDER BY next_due_on IS NULL, next_due_on, last_received_on DESC, id`,
    )
    .all(loanId) as TicklerRow[];
}

/** Kind, frequency, due date and note: the add form and the edit fold share them. */
function ticklerFields(row: TicklerRow | null, today: string): SafeHtml[] {
  return [
    selectField('Kind', 'kind', vocabOptions(TICKLER_KINDS), row?.kind ?? 'annual_financials'),
    selectField('Repeats', 'frequency', FREQUENCIES, row?.frequency ?? 'annual'),
    dateField('Next due', 'nextDueOn', row?.next_due_on ?? today, true),
    textField('Note', 'note', row?.note ?? '', { max: 500 }),
  ];
}

function rowActions(row: TicklerRow, view: TicklerView): SafeHtml {
  const base = loanPath(view.loanId, `/ticklers/${row.id}`);
  const receive =
    row.next_due_on === null
      ? ''
      : postForm(
          `${base}/receive`,
          'Mark received',
          [dateField('Received on', 'receivedOn', view.today, true)],
          row.version,
        );
  const edit =
    row.next_due_on === null
      ? ''
      : addDetails({
          id: `tickler-${row.id}`,
          summary: 'Edit',
          formAction: `${base}/update`,
          body: postForm(
            `${base}/update`,
            'Save tickler',
            ticklerFields(row, view.today),
            row.version,
          ),
        });
  const remove = postForm(`${base}/remove`, 'Remove', [], row.version);
  return html`${receive}${edit}${remove}`;
}

function ticklerLine(row: TicklerRow, view: TicklerView): SafeHtml {
  const due =
    row.next_due_on === null
      ? html`Received`
      : html`${dateTag(row.next_due_on)} ${daysPill(row.next_due_on, view.today)}`;
  const label = FREQUENCIES.find(([key]) => key === row.frequency)?.[1] ?? row.frequency;
  return html`<tr>
    <td>
      ${labelOf(TICKLER_KINDS, row.kind)}
      <div class="sub">${label}${row.note ? `: ${row.note}` : ''}</div>
    </td>
    <td>${due}</td>
    <td>${row.last_received_on ? dateTag(row.last_received_on) : ''}</td>
    ${view.writable ? html`<td class="actions">${rowActions(row, view)}</td>` : ''}
  </tr>`;
}

/**
 * Ticklers: documents the banker collects from the borrower on a schedule. They record that a
 * document was requested and received, never whether a covenant was met.
 */
export function ticklersCard(db: DatabaseSync, view: TicklerView): SafeHtml {
  const rows = ticklerRows(db, view.loanId).map((row) => ticklerLine(row, view));
  const headers = ['Tickler', 'Next due', 'Last received'];
  const body = table(view.writable ? [...headers, ''] : headers, rows, 'No ticklers.');
  const action = loanPath(view.loanId, '/ticklers');
  const add = view.writable
    ? addDetails({
        id: 'tickler',
        summary: 'Add a tickler',
        formAction: action,
        body: postForm(action, 'Add tickler', ticklerFields(null, view.today)),
      })
    : '';
  return card('Ticklers', html`${body}${add}`);
}
