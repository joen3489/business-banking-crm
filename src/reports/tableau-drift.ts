import type { DatabaseSync } from 'node:sqlite';
import { visibleSql } from '../auth/scope.ts';
import { sightOf } from '../auth/sight.ts';
import type { Sight } from '../auth/sight.ts';
import { companyPath, dealPath, loanPath } from '../http/paths.ts';
import { loanDifferences, membersInTableauOnly } from '../tableau/loan-diff.ts';
import { NEVER_SYNCED, SYNCED_SQL } from '../tableau/feeds.ts';
import { tableauLockSql } from '../tableau/lock.ts';
import type { Cell, ReportContext, Section } from './table.ts';

/** Where a company's manager was set by a manager feed that its admin left on, not opted out. */
const TABLEAU_SET =
  'EXISTS (SELECT 1 FROM company_rm_source ts WHERE ts.company_id = c.id AND ts.managed_in_crm = 0)';

/** A live row of a feed that is on and sets managers lists the company. */
const LISTED = `EXISTS (SELECT 1 FROM tableau_rows lr JOIN tableau_feeds lf ON lf.id = lr.feed_id
  WHERE lr.company_id = c.id AND lr.stale_at IS NULL AND lf.active = 1 AND lf.role = 'rm_source')`;

function link(text: string, href: string): Cell {
  return { text, href };
}

type DealRow = {
  company_id: string;
  legal_name: string;
  manager: string;
  deal_id: string;
  deal: string;
  deal_owner: string | null;
  stage: string;
  amount_cents: number | null;
};

/** Open deals worked by someone other than the client's official manager. */
function otherOwnerDeals(db: DatabaseSync, sight: Sight): Section {
  const rows = db
    .prepare(
      `SELECT c.id AS company_id, c.legal_name, m.display_name AS manager, d.id AS deal_id,
         d.name AS deal, o.display_name AS deal_owner, s.name AS stage, d.amount_cents
       FROM deals d JOIN companies c ON c.id = d.company_id
       JOIN users m ON m.id = c.owner_id LEFT JOIN users o ON o.id = d.owner_id
       JOIN pipeline_stages s ON s.id = d.stage_id
       WHERE d.status = 'open' AND c.archived_at IS NULL AND ${TABLEAU_SET}
         AND d.owner_id IS NOT c.owner_id AND ${visibleSql(sight, 'deals', 'd')}
       ORDER BY c.legal_name COLLATE NOCASE, d.name COLLATE NOCASE, d.id`,
    )
    .all() as DealRow[];
  return {
    slug: 'deal-owner',
    title: 'Open deals owned by someone other than the relationship manager',
    headers: ['Client', 'Relationship manager', 'Deal', 'Deal owner', 'Stage', 'Amount'],
    rows: rows.map((row) => [
      link(row.legal_name, companyPath(row.company_id)),
      row.manager,
      link(row.deal, dealPath(row.deal_id)),
      row.deal_owner ?? 'Unassigned',
      row.stage,
      row.amount_cents === null ? null : { cents: row.amount_cents },
    ]),
    numeric: [6],
    empty: 'Every open deal is owned by its relationship manager.',
  };
}

type MissingRow = {
  id: string;
  legal_name: string;
  owner: string | null;
  n: number;
  cents: number;
};

/** Clients with open deals that no live row of a manager feed lists. */
function notInFeed(db: DatabaseSync, sight: Sight): Section {
  const feeds = db.prepare(
    `SELECT max(${SYNCED_SQL('f')}) AS synced FROM tableau_feeds f
     WHERE f.active = 1 AND f.role = 'rm_source'`,
  );
  const synced = (feeds.get() as { synced: number | null }).synced;
  const rows = synced
    ? (db
        .prepare(
          `SELECT c.id, c.legal_name, u.display_name AS owner, count(*) AS n,
             coalesce(sum(d.amount_cents), 0) AS cents
           FROM deals d JOIN companies c ON c.id = d.company_id LEFT JOIN users u ON u.id = c.owner_id
           WHERE d.status = 'open' AND c.archived_at IS NULL AND NOT ${LISTED}
             AND ${visibleSql(sight, 'deals', 'd')}
           GROUP BY c.id ORDER BY c.legal_name COLLATE NOCASE, c.id`,
        )
        .all() as MissingRow[])
    : [];
  return {
    slug: 'not-in-feed',
    title: 'Clients with open deals that the manager feed does not list',
    headers: ['Client', 'Owner in the CRM', 'Open deals', 'Open amount'],
    rows: rows.map((row) => [
      link(row.legal_name, companyPath(row.id)),
      row.owner ?? 'Unassigned',
      row.n,
      { cents: row.cents },
    ]),
    numeric: [3, 4],
    empty:
      synced === 0
        ? `${NEVER_SYNCED}: the manager feed has not run yet, so no client is checked.`
        : 'Every client with open deals is in the manager feed.',
  };
}

/** Manager values in the reports that match no CRM user. */
function unmappedManagers(db: DatabaseSync): Section {
  const rows = db
    .prepare(
      `SELECT f.name AS feed, r.rm_value AS value, count(*) AS n FROM tableau_rows r
       JOIN tableau_feeds f ON f.id = r.feed_id
       WHERE r.rm_value IS NOT NULL AND r.rm_user_id IS NULL AND r.stale_at IS NULL
       GROUP BY f.id, r.rm_value ORDER BY f.name COLLATE NOCASE, r.rm_value`,
    )
    .all() as Array<{ feed: string; value: string; n: number }>;
  return {
    slug: 'unmapped',
    title: 'Tableau managers with no CRM user',
    headers: ['Feed', 'Value in the report', 'Rows'],
    rows: rows.map((row) => [row.feed, row.value, row.n]),
    numeric: [3],
    empty: 'Every manager in the reports is a CRM user.',
  };
}

type ChangeRow = {
  id: string;
  legal_name: string;
  was: string | null;
  now: string;
  feed: string;
  at: string;
};

/** Companies whose manager the feed's latest sync changed, from whom to whom. */
function changedInLastSync(db: DatabaseSync): Section {
  const rows = db
    .prepare(
      `SELECT c.id, c.legal_name, p.display_name AS was, u.display_name AS now, f.name AS feed,
         s.changed_at AS at
       FROM company_rm_source s JOIN companies c ON c.id = s.company_id
       JOIN tableau_feeds f ON f.id = s.feed_id JOIN users u ON u.id = c.owner_id
       LEFT JOIN users p ON p.id = s.previous_owner_id
       WHERE s.previous_owner_id IS NOT c.owner_id AND c.archived_at IS NULL
         AND s.changed_at >= (SELECT max(r.started_at) FROM tableau_runs r
           WHERE r.feed_id = s.feed_id AND r.status IN ('ok', 'partial'))
       ORDER BY c.legal_name COLLATE NOCASE, c.id`,
    )
    .all() as ChangeRow[];
  return {
    slug: 'changed',
    title: 'Relationship manager changed in the last sync',
    headers: ['Client', 'From', 'To', 'Feed', 'Changed on'],
    rows: rows.map((row) => [
      link(row.legal_name, companyPath(row.id)),
      row.was ?? 'Unassigned',
      row.now,
      row.feed,
      row.at.slice(0, 10),
    ]),
    numeric: [],
    empty: 'The last sync changed no relationship manager.',
  };
}

type KeptRow = { id: string; legal_name: string; manager: string; handed: string };

/**
 * Companies whose manager Tableau sets that stayed with a person whose book was handed over after
 * Tableau named them: the handover leaves such companies where they are.
 */
function keptByHandover(db: DatabaseSync): Section {
  const rows = db
    .prepare(
      `SELECT * FROM (
         SELECT c.id, c.legal_name, u.display_name AS manager,
           (SELECT max(a.at) FROM audit_log a WHERE a.command = 'user.handover'
              AND a.record_id = c.owner_id AND a.at > s.changed_at) AS handed
         FROM companies c JOIN company_rm_source s ON s.company_id = c.id
         JOIN users u ON u.id = c.owner_id
         WHERE c.archived_at IS NULL AND ${tableauLockSql('c')}
       ) WHERE handed IS NOT NULL ORDER BY legal_name COLLATE NOCASE, id`,
    )
    .all() as KeptRow[];
  return {
    slug: 'kept',
    title: 'Kept by a handover because Tableau manages them',
    headers: ['Client', 'Relationship manager', 'Handover on'],
    rows: rows.map((row) => [
      link(row.legal_name, companyPath(row.id)),
      row.manager,
      row.handed.slice(0, 10),
    ]),
    numeric: [],
    empty: 'No handover has left a Tableau-managed client behind.',
  };
}

/** Open CRM loans whose balance or maturity differs from the loan-keyed Tableau feed that lists them. */
function loansThatDiffer(db: DatabaseSync, sight: Sight): Section {
  const rows = loanDifferences(db, sight).flatMap((loan) => {
    const borrower = loan.borrowerId
      ? link(loan.borrowerName ?? '', companyPath(loan.borrowerId))
      : 'No borrower';
    const where = [link(loan.loanNumber, loanPath(loan.loanId)), borrower];
    const balance = loan.balance
      ? [
          [
            ...where,
            'Balance',
            { cents: loan.balance.crmCents },
            loan.balance.crmAsOf,
            { cents: loan.balance.tableauCents },
            loan.seenOn,
            loan.feed,
          ],
        ]
      : [];
    const maturity = loan.maturity
      ? [
          [
            ...where,
            'Maturity',
            loan.maturity.crmOn,
            null,
            loan.maturity.tableauOn,
            loan.seenOn,
            loan.feed,
          ],
        ]
      : [];
    return [...balance, ...maturity] as Cell[][];
  });
  return {
    slug: 'loans-differ',
    title: 'Loans that differ from Tableau',
    headers: ['Loan', 'Borrower', 'Figure', 'CRM', 'CRM date', 'Tableau', 'Tableau date', 'Feed'],
    rows,
    numeric: [],
    empty: 'No loan has a balance or maturity that differs from Tableau.',
  };
}

/** Companies a Tableau member feed lists that the CRM holds as prospects or without a membership. */
function membersOnlyInTableau(db: DatabaseSync): Section {
  return {
    slug: 'members-differ',
    title: 'Members in Tableau, prospects in the CRM',
    headers: ['Client', 'Member number', 'In the CRM', 'Feed', 'Tableau date'],
    rows: membersInTableauOnly(db).map((row) => [
      link(row.companyName, companyPath(row.companyId)),
      row.memberNumber,
      row.why,
      row.feed,
      row.seenOn,
    ]),
    numeric: [],
    empty: 'Every member Tableau lists is a member in the CRM.',
  };
}

/** Where the CRM and Tableau disagree: who is in charge, loan figures and who is a member. Managers and admins only (the route says so). */
export function tableauDriftSections(context: ReportContext): Section[] {
  const { db, actor } = context;
  const sight = sightOf(db, actor);
  return [
    otherOwnerDeals(db, sight),
    notInFeed(db, sight),
    unmappedManagers(db),
    changedInLastSync(db),
    keptByHandover(db),
    loansThatDiffer(db, sight),
    membersOnlyInTableau(db),
  ];
}
