import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { configuredToday } from '../../dates.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath, contactPath } from '../paths.ts';
import { card, pill } from './layout-widgets.ts';
import { addDetails, emptyRow, longDate } from './record-layout.ts';
import { dateField, postForm, selectField, table, textField } from './widgets.ts';
import { branchOptions } from './companies.ts';
import { canWrite, isManager } from './directory-widgets.ts';
import { dateTag } from './when.ts';

type HistoryRow = {
  id: string;
  member_number: string;
  opened_on: string;
  closed_on: string | null;
  branch_id: string | null;
  branch_name: string | null;
  version: number;
};

function historyOf(db: DatabaseSync, column: string, holderId: string): HistoryRow[] {
  return db
    .prepare(
      `SELECT m.id, m.member_number, m.opened_on, m.closed_on, m.branch_id, m.version,
              b.name AS branch_name
       FROM memberships m LEFT JOIN branches b ON b.id = m.branch_id
       WHERE m.${column} = ? AND m.archived_at IS NULL
       ORDER BY m.closed_on IS NOT NULL, m.opened_on DESC, m.id`,
    )
    .all(holderId) as HistoryRow[];
}

const memberHref = (id: string) => `/members/${encodeURIComponent(id)}`;

function rowActions(db: DatabaseSync, actor: Actor, row: HistoryRow, hasOpen: boolean): SafeHtml {
  const base = memberHref(row.id);
  const parts: SafeHtml[] = [];
  if (canWrite(actor) && row.closed_on === null) {
    const close = postForm(
      `${base}/close`,
      'Close membership',
      [dateField('Closed on', 'closedOn', configuredToday(), true)],
      row.version,
    );
    parts.push(
      addDetails({
        id: `close-${row.id}`,
        summary: 'Close membership',
        formAction: `${base}/close`,
        body: close,
      }),
    );
  }
  if (isManager(actor) && row.closed_on !== null && !hasOpen) {
    parts.push(postForm(`${base}/reopen`, 'Reopen', [], row.version));
  }
  if (isManager(actor)) {
    const fields = [
      textField('Member number', 'memberNumber', row.member_number, { required: true, max: 40 }),
      dateField('Opened on', 'openedOn', row.opened_on, true),
      selectField('Branch', 'branchId', branchOptions(db), row.branch_id ?? '', 'No branch'),
    ];
    parts.push(
      addDetails({
        id: `correct-${row.id}`,
        summary: 'Correct details',
        formAction: `${base}/correct`,
        body: postForm(`${base}/correct`, 'Save correction', fields, row.version),
      }),
    );
  }
  return html`${parts}`;
}

function historyRow(db: DatabaseSync, actor: Actor, row: HistoryRow, hasOpen: boolean): SafeHtml {
  const status = row.closed_on ? `Closed ${longDate(row.closed_on)}` : 'Open';
  return html`<tr>
    <td><a href="${memberHref(row.id)}">${row.member_number}</a></td>
    <td>${dateTag(row.opened_on)}</td>
    <td>${status}</td>
    <td>${row.branch_name ?? ''}</td>
    <td>${rowActions(db, actor, row, hasOpen)}</td>
  </tr>`;
}

function openForm(db: DatabaseSync, action: string): SafeHtml {
  const form = postForm(action, 'Open membership', [
    textField('Member number', 'memberNumber', '', { required: true, max: 40 }),
    dateField('Opened on', 'openedOn', configuredToday(), true),
    selectField('Branch', 'branchId', branchOptions(db), '', 'Use the record branch'),
  ]);
  return addDetails({
    id: 'open-membership',
    summary: 'Open a membership',
    formAction: action,
    body: form,
  });
}

function panelFor(
  db: DatabaseSync,
  actor: Actor,
  kind: { column: string; action: string },
  holderId: string,
): SafeHtml {
  const rows = historyOf(db, kind.column, holderId);
  if (rows.length === 0) {
    const open = canWrite(actor) ? openForm(db, kind.action) : '';
    return emptyRow('No membership recorded', open);
  }
  const current = rows.find((row) => row.closed_on === null);
  const headline = current
    ? html`<p>
        ${pill('Member', 'good')} Member number
        <a href="${memberHref(current.id)}"><strong>${current.member_number}</strong></a
        >, since ${longDate(current.opened_on)}.
      </p>`
    : html`<p>No open membership.</p>`;
  const headers = ['Member number', 'Opened', 'Status', 'Branch', ''];
  const lines = rows.map((row) => historyRow(db, actor, row, current !== undefined));
  const open = canWrite(actor) && !current ? openForm(db, kind.action) : '';
  return card(
    'Membership',
    html`${headline}${table(headers, lines, 'No membership history.')}${open}`,
  );
}

export function companyMembershipPanel(db: DatabaseSync, actor: Actor, id: string): SafeHtml {
  return panelFor(db, actor, { column: 'company_id', action: companyPath(id, '/membership') }, id);
}

export function contactMembershipPanel(db: DatabaseSync, actor: Actor, id: string): SafeHtml {
  return panelFor(db, actor, { column: 'contact_id', action: contactPath(id, '/membership') }, id);
}
