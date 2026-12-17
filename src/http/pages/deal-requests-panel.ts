import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { SIGHT_CHECKED } from '../../auth/scope.ts';
import type { DealRequestRow } from '../../commands/deal-requests.ts';
import { WRITERS } from '../../commands/shared.ts';
import { configuredToday } from '../../dates.ts';
import { activeChoices } from '../../domain/choices.ts';
import { dealRequests, tallyOf } from '../../domain/deal-requests.ts';
import { REQUEST_STARTERS_BY_FAMILY } from '../../domain/vocab.ts';
import { html, registerSavedNotice } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { dealPath } from '../paths.ts';
import { card } from './layout-widgets.ts';
import type { PanelExtras } from './panels.ts';
import { addDetails, emptyRow } from './record-layout.ts';
import { dateTag } from './when.ts';
import { dateField, postForm, table, textField } from './widgets.ts';

const NOTICES: Record<string, string> = {
  requested: 'Saved. Added to the document requests.',
  'request-received': 'Saved. Marked received.',
  'request-waived': 'Saved. Marked not needed.',
  'request-reopened': 'Saved. Back on the outstanding list.',
  'request-removed': 'Saved. Removed from the document requests.',
};
for (const [name, text] of Object.entries(NOTICES)) {
  registerSavedNotice(name, () => html`<p class="notice" role="status">${text}</p>`);
}

export const REQUESTS_PATH = '/requests';

type View = { dealId: string; writable: boolean; today: string };

function statusText(row: DealRequestRow): SafeHtml {
  if (row.status === 'received') {
    return html`Received ${dateTag(row.received_on)}`;
  }
  return row.status === 'waived' ? html`Not needed` : html`<strong>Outstanding</strong>`;
}

function rowActions(row: DealRequestRow, view: View): SafeHtml {
  const base = dealPath(view.dealId, `${REQUESTS_PATH}/${encodeURIComponent(row.id)}`);
  const small = { small: true } as const;
  if (row.status !== 'requested') {
    return html`<div class="request-row-actions">
      ${postForm(`${base}/reopen`, 'Mark outstanding', [], row.version, small)}
    </div>`;
  }
  return html`<div class="request-row-actions">
    ${postForm(
      `${base}/receive`,
      'Mark received',
      [dateField('Received on', 'receivedOn', view.today, true)],
      row.version,
      { small: true, variant: 'primary' },
    )}
    ${postForm(`${base}/waive`, 'Not needed', [], row.version, small)}
    ${postForm(`${base}/remove`, 'Remove', [], row.version)}
  </div>`;
}

function requestLine(row: DealRequestRow, view: View): SafeHtml {
  return html`<tr>
    <td>${row.label}</td>
    <td>${dateTag(row.requested_on)}</td>
    <td>${statusText(row)}</td>
    ${view.writable ? html`<td>${rowActions(row, view)}</td>` : ''}
  </tr>`;
}

/** The starter items of the deal's product family that are not already outstanding. */
function starterChoices(db: DatabaseSync, dealId: string, rows: DealRequestRow[]): string[] {
  const family = db
    .prepare(
      `SELECT ${SIGHT_CHECKED} p.family FROM deals d JOIN products p ON p.key = d.product WHERE d.id = ?`,
    )
    .get(dealId) as { family: string } | undefined;
  const list = family ? REQUEST_STARTERS_BY_FAMILY[family.family] : undefined;
  const open = new Set(
    rows.filter((row) => row.status === 'requested').map((row) => row.label.toLowerCase()),
  );
  return list
    ? activeChoices(list)
        .map(([, label]) => label)
        .filter((label) => !open.has(label.toLowerCase()))
    : [];
}

function addForm(db: DatabaseSync, view: View, rows: DealRequestRow[]): SafeHtml {
  const action = dealPath(view.dealId, REQUESTS_PATH);
  const starters = starterChoices(db, view.dealId, rows);
  const boxes = starters.length
    ? html`<fieldset class="request-starters">
        <legend>Starter list for this product</legend>
        ${starters.map(
          (label) =>
            html`<label><input type="checkbox" name="labels" value="${label}" /> ${label}</label>`,
        )}
      </fieldset>`
    : html``;
  return addDetails({
    id: 'add-request',
    summary: 'Add documents',
    formAction: action,
    body: postForm(action, 'Add to the list', [
      boxes,
      textField('Other document', 'labels', '', { max: 200 }),
      dateField('Requested on', 'requestedOn', view.today, true),
    ]),
  });
}

/** The deal's primary contact when they are marked Do not email. */
function doNotEmailContact(db: DatabaseSync, dealId: string): string | undefined {
  const row = db
    .prepare(
      `SELECT c.display_name AS name FROM deals d
       JOIN contacts c ON c.id = d.primary_contact_id
       WHERE d.id = ? AND c.do_not_email_at IS NOT NULL`,
    )
    .get(dealId) as { name: string } | undefined;
  return row?.name;
}

/**
 * "Email the outstanding items": the compose page, prefilled; nothing is sent until Send. Not
 * offered when the deal's primary contact is marked Do not email.
 */
function emailLink(
  db: DatabaseSync,
  dealId: string,
  outstanding: number,
  extras?: PanelExtras,
): SafeHtml | '' {
  if (!extras?.email || outstanding === 0) {
    return '';
  }
  const blocked = doNotEmailContact(db, dealId);
  if (blocked) {
    return html`<p class="muted">${blocked} is marked Do not email. Ask for these another way.</p>`;
  }
  return html`<a class="button small" href="${dealPath(dealId, '/email')}?prefill=requests"
    >Email the outstanding items</a
  >`;
}

/**
 * Document requests on a deal: the named items the banker needs from the member, each with the day
 * it was requested and whether it arrived. The files themselves stay in OneDrive (see Files).
 */
export function dealRequestsPanel(
  db: DatabaseSync,
  actor: Actor,
  dealId: string,
  extras?: PanelExtras,
): SafeHtml {
  const view = {
    dealId,
    writable: (WRITERS as readonly string[]).includes(actor.role),
    today: configuredToday(),
  };
  const rows = dealRequests(db, dealId);
  if (rows.length === 0) {
    return emptyRow('No documents requested.', view.writable ? addForm(db, view, rows) : '');
  }
  const tally = tallyOf(rows);
  const progress =
    tally.total > 0
      ? html`<p class="request-progress">${tally.outstanding} of ${tally.total} outstanding</p>`
      : '';
  const headers = ['Document', 'Requested', 'Status'];
  const list = table(
    view.writable ? [...headers, ''] : headers,
    rows.map((row) => requestLine(row, view)),
    'No documents requested yet.',
  );
  const email = emailLink(db, dealId, tally.outstanding, extras);
  const add = view.writable ? addForm(db, view, rows) : '';
  return card('Document requests', html`${progress}${list}${email}${add}`);
}
