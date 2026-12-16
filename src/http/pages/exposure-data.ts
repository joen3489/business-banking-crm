import type { DatabaseSync } from 'node:sqlite';
import { visibleSql } from '../../auth/scope.ts';
import type { Sight } from '../../auth/sight.ts';
import { lendingPipelineSql, loanShareSql } from '../../domain/exposure.ts';
import { formatCents, formatRate } from '../../money.ts';
import { dealPath, loanPath } from '../paths.ts';
import { relatedCompanies } from './related-data.ts';
import { kindCell } from './related-panel.ts';

/** A booked loan, an open lending deal, or a loan a related company guarantees. */
export type ExposureKind = 'loan' | 'pipeline' | 'guaranty';

export type ExposureLine = {
  kind: ExposureKind;
  href: string;
  label: string;
  companyId: string;
  companyName: string;
  /** How the company the line counts for is related: "This company", "Affiliate", "Shares guarantor: …". */
  relation: string;
  /** The participation share or the guaranty, in plain words; '' for none. */
  note: string;
  cents: number;
};

/** What the viewer may see of the credit union's total exposure to a company and its family. */
export type Exposure = {
  lines: ExposureLine[];
  bookedCents: number;
  pipelineCents: number;
  guarantyCents: number;
  totalCents: number;
  /** Some related loan or lending deal sits in a team the viewer cannot see; nothing more is said. */
  hidden: boolean;
};

type Circle = Map<string, { name: string; relation: string }>;

type SharedRow = { id: string; name: string; guarantor: string };

/** Other companies whose visible open loans share a guarantor (a person or a company) with this one's. */
function sharedGuarantorCompanies(db: DatabaseSync, sight: Sight, companyId: string): SharedRow[] {
  return db
    .prepare(
      `SELECT DISTINCT co.id, co.legal_name AS name, COALESCE(p.display_name, gc.legal_name) AS guarantor
       FROM loans mine
       JOIN loan_guarantors g ON g.loan_id = mine.id
       JOIN loan_guarantors g2 ON g2.loan_id <> mine.id
         AND (g2.contact_id = g.contact_id OR g2.company_id = g.company_id)
       JOIN loans other ON other.id = g2.loan_id
       JOIN companies co ON co.id = other.borrower_company_id AND co.merged_into_id IS NULL
       LEFT JOIN contacts p ON p.id = g.contact_id
       LEFT JOIN companies gc ON gc.id = g.company_id
       WHERE mine.borrower_company_id = ?1 AND co.id <> ?1
         AND mine.closed_on IS NULL AND other.closed_on IS NULL
         AND ${visibleSql(sight, 'loans', 'mine')} AND ${visibleSql(sight, 'loans', 'other')}
       ORDER BY co.legal_name COLLATE NOCASE, co.id, guarantor`,
    )
    .all(companyId) as SharedRow[];
}

/** The company, its related companies and the companies sharing a guarantor, each with how it relates. */
function circleOf(db: DatabaseSync, sight: Sight, companyId: string): Circle {
  const own = db.prepare('SELECT legal_name FROM companies WHERE id = ?').get(companyId) as
    { legal_name: string } | undefined;
  const circle: Circle = new Map([
    [companyId, { name: own?.legal_name ?? '', relation: 'This company' }],
  ]);
  for (const row of relatedCompanies(db, sight, companyId)) {
    circle.set(row.companyId, { name: row.name, relation: kindCell(row) });
  }
  const shared = new Map<string, { name: string; guarantors: string[] }>();
  for (const row of sharedGuarantorCompanies(db, sight, companyId)) {
    const entry = shared.get(row.id) ?? { name: row.name, guarantors: [] };
    entry.guarantors.push(row.guarantor);
    shared.set(row.id, entry);
  }
  for (const [id, entry] of shared) {
    if (!circle.has(id)) {
      circle.set(id, {
        name: entry.name,
        relation: `Shares guarantor: ${entry.guarantors.join(', ')}`,
      });
    }
  }
  return circle;
}

type LoanRow = {
  id: string;
  loan_number: string | null;
  company_id: string;
  participation: string | null;
  participation_share_bps: number | null;
  cents: number;
};

function shareNote(row: { participation: string | null; participation_share_bps: number | null }) {
  return row.participation && row.participation_share_bps
    ? `Participation ${row.participation}, our share ${formatRate(row.participation_share_bps)}`
    : '';
}

function loanLabel(number: string | null): string {
  return number ? `Loan ${number}` : 'Loan (no number)';
}

function bookedLines(db: DatabaseSync, sight: Sight, ids: string, circle: Circle): ExposureLine[] {
  const rows = db
    .prepare(
      `SELECT l.id, l.loan_number, l.borrower_company_id AS company_id, l.participation,
              l.participation_share_bps, ${loanShareSql('l')} AS cents
       FROM loans l
       WHERE l.borrower_company_id IN (SELECT value FROM json_each(?))
         AND l.status = 'booked' AND l.closed_on IS NULL AND ${visibleSql(sight, 'loans', 'l')}
       ORDER BY l.loan_number, l.id`,
    )
    .all(ids) as LoanRow[];
  return rows.map((row) => ({
    kind: 'loan',
    href: loanPath(row.id),
    label: loanLabel(row.loan_number),
    companyId: row.company_id,
    companyName: circle.get(row.company_id)?.name ?? '',
    relation: circle.get(row.company_id)?.relation ?? '',
    note: shareNote(row),
    cents: row.cents,
  }));
}

type DealRow = { id: string; name: string; company_id: string; cents: number };

function pipelineLines(
  db: DatabaseSync,
  sight: Sight,
  ids: string,
  circle: Circle,
): ExposureLine[] {
  const rows = db
    .prepare(
      `SELECT d.id, d.name, d.company_id, COALESCE(d.amount_cents, 0) AS cents
       FROM deals d LEFT JOIN products p ON p.key = d.product
       WHERE d.company_id IN (SELECT value FROM json_each(?))
         AND ${lendingPipelineSql('d', 'p')} AND ${visibleSql(sight, 'deals', 'd')}
       ORDER BY d.name COLLATE NOCASE, d.id`,
    )
    .all(ids) as DealRow[];
  return rows.map((row) => ({
    kind: 'pipeline',
    href: dealPath(row.id),
    label: row.name,
    companyId: row.company_id,
    companyName: circle.get(row.company_id)?.name ?? '',
    relation: circle.get(row.company_id)?.relation ?? '',
    note: '',
    cents: row.cents,
  }));
}

type GuarantyRow = LoanRow & {
  borrower_name: string | null;
  guarantee: string;
  limit_cents: number | null;
};

function guarantyNote(row: GuarantyRow, guarantor: string): string {
  const limit = row.limit_cents === null ? '' : `, limited to ${formatCents(row.limit_cents)}`;
  const share = shareNote(row);
  return `Guaranteed by ${guarantor}${limit}${share ? `. ${share}` : ''}`;
}

/** Loans to companies outside the circle that a company in it guarantees; a limit caps the figure. */
function guarantyLines(
  db: DatabaseSync,
  sight: Sight,
  ids: string,
  circle: Circle,
): ExposureLine[] {
  const rows = db
    .prepare(
      `SELECT l.id, l.loan_number, g.company_id, b.legal_name AS borrower_name, g.guarantee,
              g.limit_cents, l.participation, l.participation_share_bps, ${loanShareSql('l')} AS cents
       FROM loan_guarantors g
       JOIN loans l ON l.id = g.loan_id
       LEFT JOIN companies b ON b.id = l.borrower_company_id
       WHERE g.company_id IN (SELECT value FROM json_each(?1))
         AND (l.borrower_company_id IS NULL
           OR l.borrower_company_id NOT IN (SELECT value FROM json_each(?1)))
         AND l.status = 'booked' AND l.closed_on IS NULL AND ${visibleSql(sight, 'loans', 'l')}
       ORDER BY l.loan_number, l.id`,
    )
    .all(ids) as GuarantyRow[];
  // A loan two companies of the circle guarantee counts once, for the first of them.
  const once = rows.filter(
    (row, index) => rows.findIndex((other) => other.id === row.id) === index,
  );
  return once.map((row) => {
    const guarantor = circle.get(row.company_id);
    return {
      kind: 'guaranty',
      href: loanPath(row.id),
      label: `${loanLabel(row.loan_number)} to ${row.borrower_name ?? 'a borrower not yet linked'}`,
      companyId: row.company_id,
      companyName: guarantor?.name ?? '',
      relation: guarantor?.relation ?? '',
      note: guarantyNote(row, guarantor?.name ?? ''),
      cents: row.limit_cents === null ? row.cents : Math.min(row.limit_cents, row.cents),
    };
  });
}

/**
 * Whether any booked loan or lending deal that would count here sits where the viewer cannot see it:
 * a loan or deal of a company in the circle, a loan one of them guarantees, or a loan sharing a
 * guarantor with this company's visible loans. Only the yes or no leaves this function.
 */
function hiddenExposure(db: DatabaseSync, sight: Sight, ids: string, companyId: string): boolean {
  const row = db
    .prepare(
      `SELECT EXISTS (
         SELECT 1 FROM loans l
         WHERE l.status = 'booked' AND l.closed_on IS NULL AND NOT (${visibleSql(sight, 'loans', 'l')})
           AND (l.borrower_company_id IN (SELECT value FROM json_each(?1))
             OR l.id IN (SELECT g.loan_id FROM loan_guarantors g
                         WHERE g.company_id IN (SELECT value FROM json_each(?1)))
             OR l.id IN (SELECT g2.loan_id FROM loan_guarantors g2
                         JOIN loan_guarantors g ON g2.contact_id = g.contact_id OR g2.company_id = g.company_id
                         JOIN loans mine ON mine.id = g.loan_id
                         WHERE mine.borrower_company_id = ?2 AND mine.closed_on IS NULL
                           AND ${visibleSql(sight, 'loans', 'mine')}))
       ) OR EXISTS (
         SELECT 1 FROM deals d LEFT JOIN products p ON p.key = d.product
         WHERE d.company_id IN (SELECT value FROM json_each(?1))
           AND ${lendingPipelineSql('d', 'p')} AND NOT (${visibleSql(sight, 'deals', 'd')})
       ) AS hidden`,
    )
    .get(ids, companyId) as { hidden: number };
  return row.hidden === 1;
}

const sumOf = (lines: ExposureLine[], kind: ExposureKind): number =>
  lines.filter((line) => line.kind === kind).reduce((sum, line) => sum + line.cents, 0);

/**
 * Booked loans, open lending pipeline and guaranties of a company, its related companies and the
 * companies whose loans share a guarantor with it, at the credit union's share. Only records the
 * viewer can see are listed or counted.
 */
export function exposureOf(db: DatabaseSync, sight: Sight, companyId: string): Exposure {
  const circle = circleOf(db, sight, companyId);
  const ids = JSON.stringify([...circle.keys()]);
  const lines = [
    ...bookedLines(db, sight, ids, circle),
    ...pipelineLines(db, sight, ids, circle),
    ...guarantyLines(db, sight, ids, circle),
  ];
  const bookedCents = sumOf(lines, 'loan');
  const pipelineCents = sumOf(lines, 'pipeline');
  const guarantyCents = sumOf(lines, 'guaranty');
  return {
    lines,
    bookedCents,
    pipelineCents,
    guarantyCents,
    totalCents: bookedCents + pipelineCents + guarantyCents,
    hidden: hiddenExposure(db, sight, ids, companyId),
  };
}
