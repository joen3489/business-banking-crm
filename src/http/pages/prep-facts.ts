import type { DatabaseSync } from 'node:sqlite';
import { SIGHT_CHECKED, visibleSql } from '../../auth/scope.ts';
import type { Sight } from '../../auth/sight.ts';
import { configuredDateOf } from '../../dates.ts';
import { PROFILE_FIELDS } from '../../enrichment/fields.ts';
import type { ProfileField } from '../../enrichment/fields.ts';
import { PROVIDER_IDS, PROVIDER_LABELS } from '../../enrichment/types.ts';
import type { Outlook, ProviderId } from '../../enrichment/types.ts';
import type { InsightData } from '../../insights/rules.ts';
import { shortDate, sourceLine } from '../../insights/format.ts';
import { loanWallSql } from '../../tableau/facts-sql.ts';
import { formatWholeDollars } from '../../money.ts';

type Fact = {
  provider: ProviderId;
  field: string;
  value_text: string | null;
  value_cents: number | null;
  value_int: number | null;
  fetched_at: string;
};

/** Providers in the order their figures are trusted when more than one has an answer. */
const PROVIDER_RANK = PROVIDER_IDS.map((id, index) => `WHEN '${id}' THEN ${index}`).join(' ');

function providerFact(db: DatabaseSync, companyId: string, field: string): Fact | undefined {
  return db
    .prepare(
      `SELECT provider, field, value_text, value_cents, value_int, fetched_at
       FROM company_profile_facts WHERE company_id = ? AND field = ?
       ORDER BY CASE provider ${PROVIDER_RANK} END LIMIT 1`,
    )
    .get(companyId, field) as Fact | undefined;
}

const factSource = (fact: Fact) =>
  sourceLine(PROVIDER_LABELS[fact.provider], configuredDateOf(fact.fetched_at));

export type CompanyFigures = {
  naics_code: string | null;
  annual_revenue_cents: number | null;
};

/** A provider's revenue estimate when one was looked up, else the CRM's own figure. */
export function revenueOf(
  db: DatabaseSync,
  companyId: string,
  company: CompanyFigures,
): InsightData['revenue'] {
  const fact = providerFact(db, companyId, 'annual_revenue');
  if (fact?.value_cents != null) {
    return { cents: fact.value_cents, source: factSource(fact) };
  }
  const own = company.annual_revenue_cents;
  return own === null ? null : { cents: own, source: 'CRM' };
}

/**
 * The sum of the Tableau column an admin marked as deposits, over the company's live report rows. A
 * loan-keyed row follows the loan wall, like the Book of business panel.
 */
export function depositsOf(
  db: DatabaseSync,
  sight: Sight,
  companyId: string,
): InsightData['deposits'] {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS found, COALESCE(SUM(f.sort_value), 0) AS cents, MAX(r.last_seen_at) AS seen,
         MIN(d.name) AS feed
       FROM client_facts f
       JOIN tableau_feeds d ON d.id = f.feed_id
       JOIN tableau_columns c ON c.feed_id = f.feed_id AND c.column_key = f.column_key
         AND c.is_deposits = 1 AND c.show_company = 1
       JOIN tableau_rows r ON r.feed_id = f.feed_id AND r.key_text = f.row_key AND r.stale_at IS NULL
       WHERE f.company_id = ? AND f.sort_value IS NOT NULL AND ${loanWallSql('f', 'd.key_kind', sight)}`,
    )
    .get(companyId) as { found: number; cents: number; seen: string | null; feed: string };
  if (row.found === 0 || row.seen === null) {
    return null;
  }
  return { cents: Math.round(row.cents), source: tableauSource(row.feed, row.seen) };
}

/** "Tableau loan portfolio, as of Dec 12, 2026": the feed's name, lower-cased at its first word, and the date it last listed the figure. */
export function tableauSource(feed: string, seen: string): string {
  const name = /^[A-Z][a-z]/.test(feed) ? `${feed.charAt(0).toLowerCase()}${feed.slice(1)}` : feed;
  return `Tableau ${name}, as of ${shortDate(configuredDateOf(seen))}`;
}

/**
 * Which of these loan numbers the CRM holds as a closed (or any other not open) loan. A report row
 * for such a loan is stale news, so its maturity is ignored. This hides a figure and shows nothing.
 */
function closedLoanNumbers(db: DatabaseSync, numbers: (string | null)[]): string[] {
  const find = db.prepare(
    `${SIGHT_CHECKED} SELECT 1 FROM loans WHERE loan_number = ? AND (closed_on IS NOT NULL OR status NOT IN ('pending', 'booked'))`,
  );
  return numbers.flatMap((number) =>
    number !== null && find.get(number) !== undefined ? [number] : [],
  );
}

type LoanLine = { loan_number: string | null; maturity_on: string };

type ReportedMaturity = LoanLine & { last_seen_at: string; feed: string };

/** "; Loan portfolio shows Sep 28, 2027, as of Dec 12, 2026" when the feed disagrees with the CRM's maturity. */
function tableauSays(other: ReportedMaturity | undefined, maturity: string): string {
  if (!other || !/^\d{4}-\d{2}-\d{2}$/.test(other.maturity_on) || other.maturity_on === maturity) {
    return '';
  }
  return `; ${other.feed} shows ${shortDate(other.maturity_on)}, as of ${shortDate(configuredDateOf(other.last_seen_at))}`;
}

/** Maturity dates of the loans the viewer may see, and of loan-keyed Tableau rows that have no CRM loan. */
export function maturitiesOf(
  db: DatabaseSync,
  sight: Sight,
  companyId: string,
): { loans: InsightData['maturities']; openLoans: number } {
  const loans = db
    .prepare(
      `SELECT l.loan_number, l.maturity_on FROM loans l
       WHERE l.borrower_company_id = ? AND l.closed_on IS NULL AND l.status IN ('pending', 'booked')
         AND ${visibleSql(sight, 'loans', 'l')}
       ORDER BY l.maturity_on IS NULL, l.maturity_on, l.id`,
    )
    .all(companyId) as { loan_number: string | null; maturity_on: string | null }[];
  const facts = db
    .prepare(
      `SELECT f.row_key AS loan_number, f.value_text AS maturity_on, r.last_seen_at, d.name AS feed
       FROM client_facts f
       JOIN tableau_feeds d ON d.id = f.feed_id AND d.key_kind = 'loan_number'
       JOIN tableau_columns c ON c.feed_id = f.feed_id AND c.column_key = f.column_key
         AND c.kind = 'date' AND c.show_company = 1 AND lower(c.label) LIKE '%matur%'
       JOIN tableau_rows r ON r.feed_id = f.feed_id AND r.key_text = f.row_key AND r.stale_at IS NULL
       WHERE f.company_id = ? AND ${loanWallSql('f', 'd.key_kind', sight)}`,
    )
    .all(companyId) as ReportedMaturity[];
  const known = new Set([
    ...loans.map((loan) => loan.loan_number),
    ...closedLoanNumbers(
      db,
      facts.map((fact) => fact.loan_number),
    ),
  ]);
  const tableauOf = new Map(facts.map((fact) => [fact.loan_number, fact]));
  const own = loans.flatMap((loan) => {
    if (!loan.maturity_on) {
      return [];
    }
    const said = tableauSays(tableauOf.get(loan.loan_number ?? ''), loan.maturity_on);
    return [
      {
        label: `Loan ${loan.loan_number ?? 'without a number'}`,
        on: loan.maturity_on,
        source: `CRM loan record${said}`,
      },
    ];
  });
  const reported = facts
    .filter((fact) => !known.has(fact.loan_number) && /^\d{4}-\d{2}-\d{2}$/.test(fact.maturity_on))
    .map((fact) => ({
      label: `Loan ${fact.loan_number}`,
      on: fact.maturity_on,
      source: tableauSource(fact.feed, fact.last_seen_at),
    }));
  return { loans: [...own, ...reported], openLoans: loans.length };
}

export type IndustryContent = {
  naics: string;
  outlook: Outlook | null;
  title: string;
  profile_ref: string;
  points: string[];
  fetched_at: string;
};

/** What Vertical IQ last said about the company's industry; none while the company has no NAICS code. */
export function industryOf(db: DatabaseSync, naics: string | null): IndustryContent | null {
  if (!naics || !/^\d{2,6}$/.test(naics)) {
    return null;
  }
  const row = db
    .prepare(
      `SELECT naics, outlook, title, profile_ref, talking_points, fetched_at
       FROM industry_profiles WHERE naics = ?`,
    )
    .get(naics) as (Omit<IndustryContent, 'points'> & { talking_points: string }) | undefined;
  return row ? { ...row, points: JSON.parse(row.talking_points) as string[] } : null;
}

export type ProfileLine = { label: string; value: string; source: string };

type Company = Record<string, string | number | null>;

const SHORT_FIELDS = [
  'industry',
  'naics_codes',
  'annual_revenue',
  'estimated_num_employees',
  'founded_year',
  'website_url',
  'phone',
  'short_description',
];

function shown(value: string | number, cents: boolean): string {
  return cents ? formatWholeDollars(Number(value)) : String(value);
}

function providerLine(
  db: DatabaseSync,
  companyId: string,
  field: string,
  spec: ProfileField,
): ProfileLine | null {
  const fact = providerFact(db, companyId, field);
  const value = fact?.value_cents ?? fact?.value_int ?? fact?.value_text;
  return fact && value != null
    ? { label: spec.label, value: shown(value, spec.kind === 'cents'), source: factSource(fact) }
    : null;
}

function lineFor(
  db: DatabaseSync,
  companyId: string,
  company: Company,
  field: string,
): ProfileLine | null {
  const spec = PROFILE_FIELDS[field];
  if (!spec) {
    return null;
  }
  const own = spec.column ? company[spec.column] : null;
  if (own !== null && own !== undefined && own !== '') {
    return { label: spec.label, value: shown(own, spec.kind === 'cents'), source: 'CRM' };
  }
  return providerLine(db, companyId, field, spec);
}

/** A short business profile: the CRM's value first, a provider's where the CRM has none, each with its source. */
export function profileLines(db: DatabaseSync, companyId: string, company: Company): ProfileLine[] {
  return SHORT_FIELDS.flatMap((field) => lineFor(db, companyId, company, field) ?? []);
}
