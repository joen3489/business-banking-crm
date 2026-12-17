import './saved-notices.ts';
import { bulkFold } from './bulk-owner.ts';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { PROSPECT_STATUSES, labelOf } from '../../domain/vocab.ts';
import { formParts, selectField, postForm, table } from './widgets.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath, contactPath, referralSourcePath } from '../paths.ts';
import { canWrite } from './directory-widgets.ts';
import { card } from './layout-widgets.ts';
import { addableLists, listsOfRecord } from './prospect-data.ts';
import type { RecordPanel } from './panels.ts';
import { addDetails, emptyRow, longDate } from './record-layout.ts';

const ADD_ACTION = '/prospecting/add';

function hidden(name: string, value: string): SafeHtml {
  return html`<input type="hidden" name="${name}" value="${value}" />`;
}

export function prospectAddForm(
  db: DatabaseSync,
  actor: Actor,
  field: 'contactId' | 'companyId' | 'referralSourceId',
  id: string,
  back: string,
): SafeHtml {
  const lists = addableLists(db, actor);
  if (lists.length === 0) {
    return html`<p class="sub">
      You have no prospect lists. <a href="/prospecting">Make one</a>.
    </p>`;
  }
  const form = postForm(ADD_ACTION, 'Add to list', [
    selectField('List', 'listId', lists, '', 'Choose a list'),
    hidden(field, id),
    hidden('returnTo', back),
  ]);
  return addDetails({
    id: 'add-to-prospect-list',
    summary: 'Add to a prospect list',
    formAction: ADD_ACTION,
    body: form,
  });
}

const PROSPECT_TARGETS = {
  contact_id: { field: 'contactId', pathOf: contactPath },
  company_id: { field: 'companyId', pathOf: companyPath },
  referral_source_id: { field: 'referralSourceId', pathOf: referralSourcePath },
} as const;

function panelFor(column: keyof typeof PROSPECT_TARGETS): RecordPanel {
  const { field, pathOf } = PROSPECT_TARGETS[column];
  return (db, actor, id) => {
    const add = canWrite(actor) ? prospectAddForm(db, actor, field, id, pathOf(id)) : '';
    const rows = listsOfRecord(db, actor, column, id).map(
      (row) =>
        html`<tr>
          <td><a href="/prospecting/${encodeURIComponent(row.list_id)}">${row.list_name}</a></td>
          <td>${labelOf(PROSPECT_STATUSES, row.status)}</td>
          <td>${row.next_follow_up ? longDate(row.next_follow_up) : ''}</td>
        </tr>`,
    );
    if (rows.length === 0) {
      return emptyRow('Not on a prospect list', add);
    }
    const body = table(['List', 'Status', 'Next follow-up'], rows, 'Not on a prospect list.');
    return card('Prospecting', html`${body}${add}`);
  };
}

export const contactProspectPanel = panelFor('contact_id');
export const companyProspectPanel = panelFor('company_id');
export const referralSourceProspectPanel = panelFor('referral_source_id');

/**
 * Wraps a list's table in the bulk-add form: a list to choose, a button and the checkboxes the
 * rows carry. It posts without script. Analysts, who cannot write, get the table as it is.
 */
export function bulkAddForm(
  db: DatabaseSync,
  actor: Actor,
  body: SafeHtml,
  enroll: SafeHtml | '' = '',
): SafeHtml {
  if (!canWrite(actor)) {
    return body;
  }
  const lists = addableLists(db, actor);
  if (lists.length === 0 && enroll === '') {
    return html`<p class="sub bulk-hint">
        To work a prospecting list, <a href="/prospecting">make a list</a> first.
      </p>
      ${body}`;
  }
  const choose = selectField('Add the checked rows to', 'listId', lists, '', 'Choose a list');
  const parts = formParts(ADD_ACTION, lists.length > 0 ? [choose] : []);
  const add = lists.length > 0 ? html`<button type="submit">Add to prospect list</button>` : '';
  return html`<form method="post" action="${ADD_ACTION}" class="bulk-add">
    ${parts.hidden} ${bulkFold(html`${parts.fields}${add}${enroll}`)} ${body}
  </form>`;
}

/** The checkbox cell of a row in a bulk-add table. */
export function pickBox(
  name: 'contactId' | 'companyId' | 'referralSourceId',
  id: string,
  label: string,
  checked = false,
): SafeHtml {
  const which = html`name="${name}" value="${id}"`;
  const ticked = checked ? html`checked` : '';
  return html`<td class="pick">
    <input type="checkbox" ${which} aria-label="${`Select ${label}`}" ${ticked} />
  </td>`;
}

/** Whether list pages draw the checkbox column: the actor can write and has a list to add to. */
export function bulkEnabled(db: DatabaseSync, actor: Actor, enroll = false): boolean {
  return canWrite(actor) && (enroll || addableLists(db, actor).length > 0);
}
