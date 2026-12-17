import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { sightOf } from '../../auth/sight.ts';
import type { Sight } from '../../auth/sight.ts';
import { isRmSetInTableau } from '../../tableau/lock.ts';
import { loanWallSql } from '../../tableau/facts-sql.ts';
import { viewLink } from '../../tableau/links.ts';
import { loanDifferences } from '../../tableau/loan-diff.ts';
import type { LoanDifference } from '../../tableau/loan-diff.ts';
import { differsMarker } from './loan-tableau.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath } from '../paths.ts';
import { card } from './layout-widgets.ts';
import { ownerForm } from './directory-widgets.ts';
import { longDate, summaryList } from './record-layout.ts';
import { postForm, table } from './widgets.ts';
import { configuredDateOf } from '../../dates.ts';
import { factText } from '../../tableau/fact-text.ts';

type Source = {
  feed_id: string;
  feed_name: string;
  managed_in_crm: number;
  version: number;
  /** Whether Tableau holds the manager now: the feed is active, a manager source, and its manager is active. */
  locked: boolean;
  /** The lock lapsed because no live row of the feed lists the company any more. */
  unlisted: boolean;
};
type Seen = { run_id: string | null; finished_at: string | null; seen: number };

function sourceOf(db: DatabaseSync, companyId: string): Source | undefined {
  const found = db
    .prepare(
      `SELECT s.feed_id, f.name AS feed_name, s.managed_in_crm, s.version,
         (f.active = 1 AND f.role = 'rm_source' AND NOT EXISTS (
           SELECT 1 FROM tableau_rows r WHERE r.feed_id = s.feed_id AND r.company_id = s.company_id
             AND r.stale_at IS NULL)) AS unlisted
       FROM company_rm_source s JOIN tableau_feeds f ON f.id = s.feed_id WHERE s.company_id = ?`,
    )
    .get(companyId) as (Omit<Source, 'locked' | 'unlisted'> & { unlisted: number }) | undefined;
  return (
    found && { ...found, locked: isRmSetInTableau(db, companyId), unlisted: found.unlisted === 1 }
  );
}

/** Whether the feed's last good sync listed the company, and when that sync finished. */
function lastSeen(db: DatabaseSync, feedId: string, companyId: string): Seen {
  const run = db
    .prepare(
      `SELECT id, finished_at FROM tableau_runs WHERE feed_id = ? AND status = 'ok'
       ORDER BY started_at DESC LIMIT 1`,
    )
    .get(feedId) as { id: string; finished_at: string } | undefined;
  const seen = run
    ? db
        .prepare(
          `SELECT 1 FROM tableau_rows WHERE feed_id = ? AND company_id = ? AND last_seen_run_id = ?
           AND stale_at IS NULL`,
        )
        .get(feedId, companyId, run.id)
    : undefined;
  return { run_id: run?.id ?? null, finished_at: run?.finished_at ?? null, seen: seen ? 1 : 0 };
}

/** Where the relationship manager comes from, when Tableau has a say: "from Tableau (feed), Dec 16, 2026". */
export function managerSourceNote(db: DatabaseSync, companyId: string): string | null {
  const source = sourceOf(db, companyId);
  if (source?.managed_in_crm === 1) {
    return 'managed in the CRM';
  }
  if (!source || (!source.locked && !source.unlisted)) {
    return null;
  }
  const seen = lastSeen(db, source.feed_id, companyId);
  const when = longDate(seen.finished_at ? configuredDateOf(seen.finished_at) : null);
  return seen.seen
    ? `from Tableau (${source.feed_name}), ${when}`
    : `Not in the last Tableau sync (${when})`;
}

/** Managers and admins may open the drift report; for others the link would only lead to a refusal. */
function driftLink(actor: Actor): SafeHtml | '' {
  return actor.role === 'admin' || actor.role === 'manager'
    ? html` <a href="/reports/tableau-drift">See where Tableau and the CRM differ</a>`
    : '';
}

/** The place to change the manager: the usual form, or a note that Tableau sets it. */
export function companyManagerControl(
  db: DatabaseSync,
  actor: Actor,
  company: { id: string; owner_id: string | null; version: number },
): SafeHtml {
  const base = companyPath(company.id);
  const source = sourceOf(db, company.id);
  const isAdmin = actor.role === 'admin';
  if (!source || (!source.locked && source.managed_in_crm === 0)) {
    return ownerForm(db, actor, base, company);
  }
  const toggle = postForm(
    `${base}/rm-management`,
    source.managed_in_crm ? 'Let Tableau set it again' : 'Manage the manager in the CRM',
    [html`<input type="hidden" name="managed" value="${source.managed_in_crm ? '' : '1'}" />`],
    source.version,
    { variant: 'secondary' },
  );
  if (source.managed_in_crm) {
    return html`${ownerForm(db, actor, base, company)}${isAdmin ? toggle : ''}`;
  }
  return html`<p>
      <strong>Managed by Tableau (${source.feed_name})</strong>
      <span class="muted">Change it there; the CRM follows on the next sync.</span
      >${driftLink(actor)}
    </p>
    ${isAdmin ? toggle : ''}`;
}

type FactRow = {
  feed_id: string;
  feed_name: string;
  view_path: string;
  key_kind: string;
  key_column: string;
  link_kind: string | null;
  link_column: string | null;
  row_key: string;
  key_display: string;
  last_seen_at: string;
  label: string;
  value_text: string;
  as_of: string;
  previous_text: string | null;
  previous_as_of: string | null;
};

/**
 * A loan-keyed row carries facts about one loan, so it follows that loan's wall: it is left out
 * when the loan exists in a team the viewer cannot see. Other rows are directory data.
 */
function factRows(db: DatabaseSync, sight: Sight, companyId: string): FactRow[] {
  const wall = loanWallSql('f', 'd.key_kind', sight);
  return db
    .prepare(
      `SELECT f.feed_id, d.name AS feed_name, d.view_path, d.key_kind, d.key_column, d.link_kind,
              d.link_column, f.row_key, r.key_display, r.last_seen_at, c.label, f.value_text,
              f.as_of, f.previous_text, f.previous_as_of
       FROM client_facts f
       JOIN tableau_feeds d ON d.id = f.feed_id
       JOIN tableau_columns c ON c.feed_id = f.feed_id AND c.column_key = f.column_key
       JOIN tableau_rows r ON r.feed_id = f.feed_id AND r.key_text = f.row_key
       WHERE f.company_id = ? AND c.show_company = 1 AND r.stale_at IS NULL AND ${wall}
       ORDER BY d.name, r.key_display, c.position`,
    )
    .all(companyId) as FactRow[];
}

/** A fact as read: written dates, whole dollars except on a loan feed. */
function shownFact(row: FactRow, text: string): string {
  return factText(text, row.key_kind === 'loan_number');
}

function factValue(row: FactRow): SafeHtml {
  const before = row.previous_text ? shownFact(row, row.previous_text) : '';
  const was = before
    ? html` <span class="muted">was ${before} on ${longDate(row.previous_as_of)}</span>`
    : '';
  return html`${shownFact(row, row.value_text)}${was}`;
}

/** "Open in Tableau": the view filtered to this client, when the feed has a plain key to filter by. */
function openLink(db: DatabaseSync, companyId: string, first: FactRow): SafeHtml | '' {
  const plain = first.key_kind === 'member_number' || first.key_kind === 'loan_number';
  const member = db
    .prepare(
      'SELECT member_number FROM memberships WHERE company_id = ? AND closed_on IS NULL AND archived_at IS NULL',
    )
    .get(companyId) as { member_number: string } | undefined;
  const target = plain
    ? viewLink(first.view_path, first.key_column, first.row_key)
    : first.link_kind === 'member_number' && first.link_column && member
      ? viewLink(first.view_path, first.link_column, member.member_number)
      : null;
  return target ? html`<a href="${target}" rel="noopener">Open in Tableau</a>` : '';
}

/** The "Differs from Tableau" marker of each loan of the feed whose figures differ from the CRM loan. */
function loanMarkers(rows: FactRow[], differences: Map<string, LoanDifference>): SafeHtml[] {
  const keys = [...new Set(rows.map((row) => row.row_key))];
  return keys.flatMap((key) => {
    const difference = rows[0]?.key_kind === 'loan_number' ? differences.get(key) : undefined;
    return difference ? [html`<p><strong>${key}</strong> ${differsMarker(difference)}</p>`] : [];
  });
}

function feedSection(
  db: DatabaseSync,
  companyId: string,
  rows: FactRow[],
  differences: Map<string, LoanDifference>,
): SafeHtml {
  const first = rows[0] as FactRow;
  const keys = [...new Set(rows.map((row) => row.row_key))];
  const labels = [...new Set(rows.map((row) => row.label))];
  const body =
    keys.length === 1
      ? summaryList(rows.map((row) => ({ label: row.label, value: factValue(row) })))
      : table(
          [first.key_kind.replace('_', ' '), ...labels],
          keys.map((key) => {
            const mine = rows.filter((row) => row.row_key === key);
            const cell = (label: string) => {
              const found = mine.find((row) => row.label === label);
              return found ? shownFact(found, found.value_text) : '';
            };
            return html`<tr>
              <td>${mine[0]?.key_display ?? ''}</td>
              ${labels.map((label) => html`<td>${cell(label)}</td>`)}
            </tr>`;
          }),
          '',
        );
  const synced = longDate(configuredDateOf(first.last_seen_at));
  return html`<h3>${first.feed_name}</h3>
    <p class="muted">Synced ${synced}. ${openLink(db, companyId, first)}</p>
    ${body} ${loanMarkers(rows, differences)}`;
}

/** The Book of business (Tableau) panel: kept columns per feed, with what each was before it changed. */
export function companyTableauPanel(
  db: DatabaseSync,
  actor: Actor,
  companyId: string,
): SafeHtml | '' {
  const rows = factRows(db, sightOf(db, actor), companyId);
  if (rows.length === 0) {
    return '';
  }
  const feeds = [...new Set(rows.map((row) => row.feed_id))];
  const loanNumbers = rows
    .filter((row) => row.key_kind === 'loan_number')
    .map((row) => row.row_key);
  const found = loanDifferences(db, sightOf(db, actor), {
    by: 'loan_number',
    values: [...new Set(loanNumbers)],
  });
  const differences = new Map(found.map((difference) => [difference.loanNumber, difference]));
  const sections = feeds.map((feedId) =>
    feedSection(
      db,
      companyId,
      rows.filter((row) => row.feed_id === feedId),
      differences,
    ),
  );
  return card('Book of business (Tableau)', html`${sections}`);
}

type ContactLine = { company_id: string; legal_name: string; manager: string | null };

/** One line per company the person works at: its official relationship manager and its first kept values. */
export function contactTableauPanel(
  db: DatabaseSync,
  actor: Actor,
  contactId: string,
): SafeHtml | '' {
  const sight = sightOf(db, actor);
  const companies = db
    .prepare(
      `SELECT c.id AS company_id, c.legal_name, u.display_name AS manager
       FROM company_contacts l JOIN companies c ON c.id = l.company_id
       LEFT JOIN users u ON u.id = c.owner_id
       WHERE l.contact_id = ? AND l.ended_on IS NULL
       ORDER BY c.legal_name COLLATE NOCASE`,
    )
    .all(contactId) as ContactLine[];
  const shown = companies
    .map((company) => ({ company, rows: factRows(db, sight, company.company_id) }))
    .filter(({ rows }) => rows.length > 0);
  if (shown.length === 0) {
    return '';
  }
  const blocks = shown.map(({ company, rows }) => {
    const facts = rows
      .slice(0, 3)
      .map((row) => ({ label: row.label, value: shownFact(row, row.value_text) }));
    return html`<div class="tableau-company">
      <h3><a href="${companyPath(company.company_id)}">${company.legal_name}</a></h3>
      ${summaryList([
        { label: 'Relationship manager', value: company.manager ?? 'Unassigned' },
        ...facts,
      ])}
    </div>`;
  });
  return card('Book of business (Tableau)', html`${blocks}`);
}
