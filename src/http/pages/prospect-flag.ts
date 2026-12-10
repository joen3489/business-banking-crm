import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { visibleSql } from '../../auth/scope.ts';
import { sightOf } from '../../auth/sight.ts';
import type { Sight } from '../../auth/sight.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { card, pageHeader } from './layout-widgets.ts';
import { postForm } from './widgets.ts';

export const OTHER_TEAM_NOTE =
  'Another team works this company. Check with your manager before pitching new credit.';

type Held = { banker: string; open_deals: number; booked_loans: number };

const OPEN_DEAL = "d.status = 'open'";
const LIVE_LOAN = "l.status IN ('pending', 'booked')";

/** Bankers other than the viewer with open deals or booked loans the viewer can see. */
function visibleHolders(db: DatabaseSync, sight: Sight, companyId: string): Held[] {
  return db
    .prepare(
      `SELECT u.display_name AS banker,
         (SELECT count(*) FROM deals d WHERE d.company_id = ? AND d.owner_id = u.id
            AND ${OPEN_DEAL} AND ${visibleSql(sight, 'deals', 'd')}) AS open_deals,
         (SELECT count(*) FROM loans l WHERE l.borrower_company_id = ? AND l.officer_id = u.id
            AND ${LIVE_LOAN} AND ${visibleSql(sight, 'loans', 'l')}) AS booked_loans
       FROM users u WHERE u.id <> ?
       ORDER BY u.display_name COLLATE NOCASE, u.id`,
    )
    .all(companyId, companyId, sight.userId)
    .filter((row) => Number(row.open_deals) + Number(row.booked_loans) > 0) as Held[];
}

/** True when open work on the company sits in a team the viewer cannot see. Nothing else leaks. */
function hiddenWork(db: DatabaseSync, sight: Sight, companyId: string): boolean {
  const found = db
    .prepare(
      `SELECT 1 WHERE EXISTS (SELECT 1 FROM deals d WHERE d.company_id = ? AND ${OPEN_DEAL}
           AND NOT (${visibleSql(sight, 'deals', 'd')}))
         OR EXISTS (SELECT 1 FROM loans l WHERE l.borrower_company_id = ? AND ${LIVE_LOAN}
           AND NOT (${visibleSql(sight, 'loans', 'l')}))`,
    )
    .get(companyId, companyId);
  return found !== undefined;
}

function plural(count: number, one: string): string {
  return count === 1 ? `an ${one}` : `${count} ${one}s`;
}

function describe(held: Held): string {
  const parts = [
    held.open_deals > 0 ? plural(held.open_deals, 'open deal') : '',
    held.booked_loans > 0 ? plural(held.booked_loans, 'booked loan').replace('an ', 'a ') : '',
  ].filter(Boolean);
  return `${held.banker} has ${parts.join(' and ')}`;
}

/** The warnings for a company: who else holds work the viewer can see, and whether a hidden team does. */
export function relationshipNotes(
  db: DatabaseSync,
  actor: Actor,
  companyId: string | null,
): string[] {
  if (!companyId) {
    return [];
  }
  const sight = sightOf(db, actor);
  const notes: string[] = [];
  const holders = visibleHolders(db, sight, companyId);
  if (holders.length > 0) {
    notes.push(`Already a relationship: ${holders.map(describe).join('; ')}.`);
  }
  if (hiddenWork(db, sight, companyId)) {
    notes.push(OTHER_TEAM_NOTE);
  }
  return notes;
}

/** The notes as a small block for a list row or form; empty when there is nothing to say. */
export function relationshipFlag(db: DatabaseSync, actor: Actor, companyId: string | null) {
  const notes = relationshipNotes(db, actor, companyId);
  if (notes.length === 0) {
    return html``;
  }
  return html`<div class="relationship-flag" role="note">
    ${notes.map((note): SafeHtml => html`<p class="sub">${note}</p>`)}
  </div>`;
}

/** The company a prospect entry would make a deal for: its own, or its contact's current one. */
export function entryCompanyId(db: DatabaseSync, entryId: string): string | null {
  const row = db
    .prepare(
      `SELECT coalesce(e.company_id, (SELECT r.company_id FROM company_contacts r
         WHERE r.contact_id = e.contact_id AND r.ended_on IS NULL
         ORDER BY r.created_at, r.id LIMIT 1)) AS company_id
       FROM prospect_entries e WHERE e.id = ?`,
    )
    .get(entryId) as { company_id: string | null } | undefined;
  return row?.company_id ?? null;
}

type Confirm = { notes: string[]; action: string; version: number; back: string };

/** The second page before a prospect is marked Converted on a company someone else works. */
export function convertConfirmPage(confirm: Confirm): SafeHtml {
  const form = postForm(
    confirm.action,
    'Mark converted anyway',
    [
      html`<input type="hidden" name="status" value="converted" />`,
      html`<input type="hidden" name="confirmRelationship" value="1" />`,
    ],
    confirm.version,
  );
  return layout(
    'Mark converted',
    html`${pageHeader('Mark converted')}
    ${card(
      'Before you convert this prospect',
      html`${confirm.notes.map((note) => html`<p>${note}</p>`)}${form}
        <p><a href="${confirm.back}">Back to the list</a></p>`,
    )}`,
  );
}
