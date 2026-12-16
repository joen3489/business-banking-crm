import type { Vocabulary } from './choices.ts';

/**
 * The credit union's share of a loan, in cents: its current balance (else the original amount), times
 * the participation share when part of the loan was sold or bought. `alias` names the loans table.
 */
export function loanShareSql(alias: string): string {
  const balance = `COALESCE(${alias}.current_balance_cents, ${alias}.original_amount_cents)`;
  return `CAST(ROUND(${balance} * COALESCE(${alias}.participation_share_bps, 10000) / 10000.0) AS INTEGER)`;
}

/**
 * An open deal that counts as lending pipeline: a lending product (an unknown product counts as
 * lending), not a renewal, whose loan is already counted, and not a relationship deal, which names
 * no product and keeps no amount. `deal` and `product` are the aliases.
 */
export function lendingPipelineSql(deal: string, product: string): string {
  return `${deal}.status = 'open' AND ${deal}.archived_at IS NULL AND ${deal}.renews_loan_id IS NULL
    AND ${deal}.product <> '' AND COALESCE(${product}.is_lending, 1) = 1
    AND NOT EXISTS (SELECT 1 FROM pipelines kind_of WHERE kind_of.id = ${deal}.pipeline_id
      AND kind_of.kind = 'relationship')`;
}

/** The NAICS sectors, by their two-digit code; manufacturing, retail and transportation span several. */
export const NAICS_SECTORS: Vocabulary = [
  ['11', 'Agriculture, forestry, fishing and hunting'],
  ['21', 'Mining, quarrying, and oil and gas extraction'],
  ['22', 'Utilities'],
  ['23', 'Construction'],
  ['31-33', 'Manufacturing'],
  ['42', 'Wholesale trade'],
  ['44-45', 'Retail trade'],
  ['48-49', 'Transportation and warehousing'],
  ['51', 'Information'],
  ['52', 'Finance and insurance'],
  ['53', 'Real estate and rental and leasing'],
  ['54', 'Professional, scientific and technical services'],
  ['55', 'Management of companies and enterprises'],
  ['56', 'Administrative and support and waste management'],
  ['61', 'Educational services'],
  ['62', 'Health care and social assistance'],
  ['71', 'Arts, entertainment and recreation'],
  ['72', 'Accommodation and food services'],
  ['81', 'Other services (except public administration)'],
  ['92', 'Public administration'],
];

const SPANS: Record<string, string> = {
  '31': '31-33',
  '32': '31-33',
  '33': '31-33',
  '44': '44-45',
  '45': '44-45',
  '48': '48-49',
  '49': '48-49',
};

/** The sector key of a NAICS code ("332710" is "31-33"), or null when the code names no sector. */
export function naicsSectorOf(naics: string | null): string | null {
  const two = naics?.trim().slice(0, 2) ?? '';
  const key = SPANS[two] ?? two;
  return NAICS_SECTORS.some(([code]) => code === key) ? key : null;
}
