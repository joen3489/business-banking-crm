import type { DatabaseSync } from 'node:sqlite';
import { visibleSql } from '../auth/scope.ts';
import { sightOf } from '../auth/sight.ts';
import { activeChoices } from '../domain/choices.ts';
import type { Vocabulary } from '../domain/choices.ts';
import {
  NAICS_SECTORS,
  lendingPipelineSql,
  loanShareSql,
  naicsSectorOf,
} from '../domain/exposure.ts';
import { COLLATERAL_TYPES, PRODUCT_FAMILIES, labelOf } from '../domain/vocab.ts';
import { rateBps } from './table.ts';
import type { Cell, ReportContext, Section } from './table.ts';
import { teamClause } from './team.ts';

export type Dimension = 'family' | 'industry' | 'collateral';

/** The three ways the report groups the book, each with the values a manager or admin can set a limit on. */
export const DIMENSIONS: readonly {
  key: Dimension;
  title: string;
  heading: string;
  choices: () => Vocabulary;
  label: (key: string) => string;
}[] = [
  {
    key: 'family',
    title: 'By product family',
    heading: 'Product family',
    choices: () => activeChoices(PRODUCT_FAMILIES),
    label: (key) => labelOf(PRODUCT_FAMILIES, key),
  },
  {
    key: 'industry',
    title: 'By industry (NAICS sector)',
    heading: 'Industry',
    choices: () => NAICS_SECTORS.map(([code, name]) => [code, `${code} ${name}`] as const),
    label: (key) => `${key} ${labelOf(NAICS_SECTORS, key)}`,
  },
  {
    key: 'collateral',
    title: 'By collateral type',
    heading: 'Collateral type',
    choices: () => activeChoices(COLLATERAL_TYPES),
    label: (key) => labelOf(COLLATERAL_TYPES, key),
  },
];

/** The flag at 80% of a limit. */
export const NEAR_LIMIT_BPS = 8000;

type BookRow = {
  family: string | null;
  naics: string | null;
  collateral: string | null;
  cents: number;
};

function keyOf(row: BookRow, dimension: Dimension): string {
  if (dimension === 'family') {
    return row.family ?? '';
  }
  return dimension === 'industry' ? (naicsSectorOf(row.naics) ?? '') : (row.collateral ?? '');
}

/** Booked, open loans the viewer sees, at the credit union's share. */
function bookedRows(context: ReportContext): BookRow[] {
  const { db, filters } = context;
  const team = teamClause(db, filters.teamId, 'l');
  return db
    .prepare(
      `SELECT p.family, c.naics_code AS naics, l.collateral_type AS collateral,
              ${loanShareSql('l')} AS cents
       FROM loans l
       LEFT JOIN products p ON p.key = l.product
       LEFT JOIN companies c ON c.id = l.borrower_company_id
       WHERE l.status = 'booked' AND l.closed_on IS NULL
         AND ${visibleSql(sightOf(db, context.actor), 'loans', 'l')} ${team ? `AND ${team}` : ''}`,
    )
    .all() as BookRow[];
}

/** Open lending deals the viewer sees, renewals left out. */
function pipelineRows(context: ReportContext): BookRow[] {
  const { db, filters } = context;
  const team = teamClause(db, filters.teamId, 'd');
  return db
    .prepare(
      `SELECT p.family, c.naics_code AS naics, d.collateral_type AS collateral,
              COALESCE(d.amount_cents, 0) AS cents
       FROM deals d
       LEFT JOIN products p ON p.key = d.product
       JOIN companies c ON c.id = d.company_id
       WHERE ${lendingPipelineSql('d', 'p')}
         AND ${visibleSql(sightOf(db, context.actor), 'deals', 'd')} ${team ? `AND ${team}` : ''}`,
    )
    .all() as BookRow[];
}

/** Every limit set, by `<dimension>:<key>`. */
export function concentrationLimits(db: DatabaseSync): Map<string, number> {
  const rows = db
    .prepare(
      'SELECT dimension, group_key, limit_cents FROM concentration_limits WHERE limit_cents IS NOT NULL',
    )
    .all() as { dimension: string; group_key: string; limit_cents: number }[];
  return new Map(rows.map((row) => [`${row.dimension}:${row.group_key}`, row.limit_cents]));
}

type Group = { key: string; booked: number; pipeline: number };

function totals(booked: BookRow[], pipeline: BookRow[], dimension: Dimension): Map<string, Group> {
  const groups = new Map<string, Group>();
  const add = (row: BookRow, part: 'booked' | 'pipeline') => {
    const key = keyOf(row, dimension);
    const group = groups.get(key) ?? { key, booked: 0, pipeline: 0 };
    group[part] += row.cents;
    groups.set(key, group);
  };
  booked.forEach((row) => add(row, 'booked'));
  pipeline.forEach((row) => add(row, 'pipeline'));
  return groups;
}

/**
 * A row's standing against its limit, most serious first: "Over limit" (booked above it), "Over
 * limit with pipeline" (booked and open lending pipeline together above it), "Near limit" (booked
 * at 80% of it or more), or nothing.
 */
export function limitFlag(booked: number, pipeline: number, limit: number | undefined): string {
  if (limit === undefined) {
    return '';
  }
  if (booked > limit) {
    return 'Over limit';
  }
  if (booked + pipeline > limit) {
    return 'Over limit with pipeline';
  }
  return rateBps(booked, limit) >= NEAR_LIMIT_BPS ? 'Near limit' : '';
}

function groupRow(group: Group, label: string, bookTotal: number, limit?: number): Cell[] {
  return [
    label,
    { cents: group.booked },
    { bps: rateBps(group.booked, bookTotal) },
    { cents: group.pipeline },
    { cents: group.booked + group.pipeline },
    limit === undefined ? null : { cents: limit },
    limit === undefined ? null : { bps: rateBps(group.booked, limit) },
    limitFlag(group.booked, group.pipeline, limit),
  ];
}

function sectionFor(
  dimension: (typeof DIMENSIONS)[number],
  booked: BookRow[],
  pipeline: BookRow[],
  limits: Map<string, number>,
): Section {
  const groups = totals(booked, pipeline, dimension.key);
  for (const [key] of dimension.choices()) {
    if (limits.has(`${dimension.key}:${key}`) && !groups.has(key)) {
      groups.set(key, { key, booked: 0, pipeline: 0 });
    }
  }
  const bookTotal = booked.reduce((sum, row) => sum + row.cents, 0);
  const labelFor = (key: string) => (key === '' ? 'Not recorded' : dimension.label(key));
  const ordered = [...groups.values()].sort(
    (left, right) =>
      Number(left.key === '') - Number(right.key === '') ||
      right.booked + right.pipeline - (left.booked + left.pipeline),
  );
  return {
    slug: dimension.key,
    title: dimension.title,
    headers: [
      dimension.heading,
      'Booked balance',
      'Share of booked',
      'Open lending pipeline',
      'Booked and pipeline',
      'Limit',
      'Use of limit',
      'Limit status',
    ],
    rows: ordered.map((group) =>
      groupRow(group, labelFor(group.key), bookTotal, limits.get(`${dimension.key}:${group.key}`)),
    ),
    numeric: [2, 3, 4, 5, 6, 7],
    phone: ['r-title', 'r-sub r-strong', 'r-sub', '', 'r-end', '', 'r-sub', 'r-act r-line'],
    note: 'Booked balances are the credit union’s share (a participation counts at our share). Pipeline is open deals on lending products; renewals are left out because their loan is already booked. Use of limit compares the booked balance with the limit. Limit status reads Over limit when booked is above the limit, Over limit with pipeline when booked and pipeline together are, and Near limit at 80% or more of it. Managers and admins set limits with Set limits above (Settings, Concentration limits).',
    empty: 'No booked loans or open lending deals.',
  };
}

/** Booked balance and open lending pipeline by product family, NAICS sector and collateral type. */
export function concentrationSections(context: ReportContext): Section[] {
  const booked = bookedRows(context);
  const pipeline = pipelineRows(context);
  const limits = concentrationLimits(context.db);
  return DIMENSIONS.map((dimension) => sectionFor(dimension, booked, pipeline, limits));
}
