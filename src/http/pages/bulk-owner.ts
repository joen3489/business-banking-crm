import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { SKIP_TEXT } from '../bulk-owner.ts';
import type { BulkKind, SkipCode } from '../bulk-owner.ts';
import { formParts, selectField } from './widgets.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { isManager } from './directory-widgets.ts';
import { managedUserOptions } from './user-pickers.ts';

/** Managers and admins reassign in bulk; bankers take a single record from its page. */
export function bulkOwnerEnabled(actor: Actor): boolean {
  return isManager(actor);
}

/** The "Set owner" part of a bulk bar: who, and a button that posts the ticked rows to the bulk route. */
export function bulkOwnerControls(db: DatabaseSync, actor: Actor, kind: BulkKind): SafeHtml | '' {
  if (!bulkOwnerEnabled(actor)) {
    return '';
  }
  const owner = selectField(
    'Give the ticked rows to',
    'ownerId',
    managedUserOptions(db, actor),
    '',
    'Choose a person',
  );
  return html`${owner}<button type="submit" formaction="/owners/bulk/${kind}">Set owner</button>`;
}

/** A bulk bar of its own, for a list that has no other bulk action: one form around the table. */
export function bulkOwnerForm(db: DatabaseSync, actor: Actor, kind: BulkKind, body: SafeHtml) {
  if (!bulkOwnerEnabled(actor)) {
    return body;
  }
  const parts = formParts(`/owners/bulk/${kind}`, []);
  return html`<form method="post" action="/owners/bulk/${kind}" class="bulk-add">
    ${parts.hidden} ${bulkFold(html`${bulkOwnerControls(db, actor, kind)}`)} ${body}
  </form>`;
}

const NOUN: Record<BulkKind, [string, string]> = {
  deals: ['deal', 'deals'],
  companies: ['company', 'companies'],
  contacts: ['contact', 'contacts'],
};

function skipLine(params: URLSearchParams): SafeHtml | '' {
  const count = Number(params.get('skipped'));
  const codes = (params.get('why') ?? '')
    .split(',')
    .filter((code): code is SkipCode => Object.hasOwn(SKIP_TEXT, code));
  if (!Number.isInteger(count) || count < 1) {
    return '';
  }
  const reasons = codes.map((code) => SKIP_TEXT[code]).join('; ');
  return html`<span>${count} left as they were: ${reasons}.</span>`;
}

/** "Moved 5 deals to Tom Reyes" with Undo, and the reason for any record that stayed put. */
export function bulkOwnerNotice(
  db: DatabaseSync,
  actor: Actor,
  kind: BulkKind,
  params: URLSearchParams,
): SafeHtml | '' {
  if (!bulkOwnerEnabled(actor)) {
    return '';
  }
  const ids = (params.get('moved') ?? '').split(',').filter(Boolean);
  const ownerId = params.get('to') ?? '';
  const owner = db.prepare('SELECT display_name FROM users WHERE id = ?').get(ownerId) as
    { display_name: string } | undefined;
  const skipped = skipLine(params);
  if (ids.length === 0 || !owner) {
    return skipped === '' ? '' : html`<div class="notice" role="status">${skipped}</div>`;
  }
  const [one, many] = NOUN[kind];
  const action = `/owners/bulk/${kind}/undo`;
  const parts = formParts(action, []);
  const undo = html`<form method="post" action="${action}">
    ${parts.hidden} ${ids.map((id) => html`<input type="hidden" name="id" value="${id}" />`)}
    <input type="hidden" name="to" value="${ownerId}" />
    <button type="submit" class="small">Undo</button>
  </form>`;
  const noun = ids.length === 1 ? one : many;
  return html`<div class="notice" role="status">
    <span>Moved ${ids.length} ${noun} to ${owner.display_name}.</span> ${skipped} ${undo}
  </div>`;
}

/** Whether the address asks for every row on the page ticked (the select-all link). */
export function allPicked(params: URLSearchParams): boolean {
  return params.get('pick') === 'all';
}

/**
 * The heading of the checkbox column: a link that redraws the page with every row ticked, or with
 * none once they are. A link needs no script; its name says what it does.
 */
export function selectAllHeading(path: string, params: URLSearchParams): SafeHtml {
  const next = new URLSearchParams(params);
  const ticked = allPicked(params);
  if (ticked) {
    next.delete('pick');
  } else {
    next.set('pick', 'all');
  }
  const label = ticked ? 'Clear the ticks on this page' : 'Select every row on this page';
  const query = next.toString();
  return html`<a
    class="select-all"
    href="${query ? `${path}?${query}` : path}"
    aria-label="${label}"
    >${ticked ? 'None' : 'All'}</a
  >`;
}

/** The bulk actions, folded by default; a phone hides them, since it lists without checkboxes. */
export function bulkFold(controls: SafeHtml): SafeHtml {
  return html`<details class="bulk-fold">
    <summary>Bulk actions on ticked rows</summary>
    <div class="bulk-bar">${controls}</div>
  </details>`;
}
