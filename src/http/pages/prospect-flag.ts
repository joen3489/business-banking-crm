import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { SIGHT_CHECKED, visibleSql } from '../../auth/scope.ts';
import { sightOf } from '../../auth/sight.ts';
import type { Sight } from '../../auth/sight.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { card, pageHeader } from './layout-widgets.ts';
import { postForm } from './widgets.ts';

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

type HiddenTeam = { team: string; holders: string | null; manager: string | null };

/**
 * Teams the viewer cannot see that hold open deals or pending or booked loans on the company, with
 * the people holding that work and the team's manager, so the banker knows whom to ask. Amounts,
 * deal names and stages are never shown.
 */
function hiddenTeams(db: DatabaseSync, sight: Sight, companyId: string): HiddenTeam[] {
  return db
    .prepare(
      `WITH work AS (
         SELECT ${SIGHT_CHECKED} d.unit_id, d.owner_id AS holder FROM deals d
           WHERE d.company_id = ? AND ${OPEN_DEAL} AND NOT (${visibleSql(sight, 'deals', 'd')})
         UNION ALL
         SELECT ${SIGHT_CHECKED} l.unit_id, l.officer_id FROM loans l
           WHERE l.borrower_company_id = ? AND ${LIVE_LOAN}
             AND NOT (${visibleSql(sight, 'loans', 'l')}))
       SELECT un.name AS team,
         (SELECT group_concat(name, ', ') FROM (SELECT DISTINCT u.display_name AS name
            FROM work w JOIN users u ON u.id = w.holder
            WHERE w.unit_id = un.id ORDER BY u.display_name COLLATE NOCASE)) AS holders,
         (SELECT m.display_name FROM users m WHERE m.unit_id = un.id AND m.role = 'manager'
            AND m.status = 'active' ORDER BY m.display_name COLLATE NOCASE LIMIT 1) AS manager
       FROM units un WHERE un.id IN (SELECT unit_id FROM work)
       ORDER BY un.name COLLATE NOCASE, un.id`,
    )
    .all(companyId, companyId) as HiddenTeam[];
}

/** "Special Assets also works this company (Omar Haddad). Talk to Omar Haddad before pitching new credit." */
export function otherTeamNote(hidden: HiddenTeam): string {
  const ask = hidden.holders ?? hidden.manager;
  const who = hidden.holders ? ` (${hidden.holders})` : '';
  const next = ask
    ? `Talk to ${ask} before pitching new credit.`
    : 'Check with your manager before pitching new credit.';
  return `${hidden.team} also works this company${who}. ${next}`;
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
  notes.push(...hiddenTeams(db, sight, companyId).map(otherTeamNote));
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

/** The same notes as a banner under a record's title; empty when there is nothing to say. */
export function relationshipBanner(db: DatabaseSync, actor: Actor, companyId: string | null) {
  const notes = relationshipNotes(db, actor, companyId);
  if (notes.length === 0) {
    return html``;
  }
  return html`<div class="relationship-banner" role="note">
    ${notes.map((note): SafeHtml => html`<p>${note}</p>`)}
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
