import { productConditions } from '../http/pages/deal-data.ts';
import type { DatabaseSync } from 'node:sqlite';
import { visibleSql } from '../auth/scope.ts';
import type { Sight } from '../auth/sight.ts';
import { forecastLabel } from '../domain/forecast.ts';
import type { Bucket } from '../domain/forecast.ts';
import { formatWholeDollars } from '../money.ts';
import { dealPath } from '../http/paths.ts';
import type { ReportFilters } from './filters.ts';
import { teamClause } from './team.ts';
import type { Cell, Section } from './table.ts';

type Compared = {
  id: string;
  name: string;
  then_close: string | null;
  then_amount: number | null;
  then_category: string;
  status: 'open' | 'won' | 'lost';
  now_close: string | null;
  now_amount: number | null;
  now_category: string;
  closed_amount: number | null;
};

type Change = {
  order: number;
  name: string;
  deal: Cell;
  change: string;
  before: string;
  after: string;
};

const ORDER = ['New', 'Won', 'Lost', 'Moved in', 'Moved out', 'Amount', 'Category'];

function inBucket(date: string | null, bucket: Bucket): boolean {
  return date !== null && date >= bucket.start && date < bucket.end;
}

function counted(close: string | null, category: string, bucket: Bucket): boolean {
  return inBucket(close, bucket) && category !== 'omitted';
}

function money(cents: number | null): string {
  return cents === null ? 'No amount' : formatWholeDollars(cents);
}

function change(row: Compared, kind: string, before: string, after: string): Change {
  const deal = { text: row.name, href: dealPath(row.id) };
  return { order: ORDER.indexOf(kind), name: row.name, deal, change: kind, before, after };
}

function movedChange(row: Compared, movedIn: boolean): Change {
  const where = (close: string | null, category: string) =>
    category === 'omitted' ? 'Omitted' : (close ?? 'No date');
  return change(
    row,
    movedIn ? 'Moved in' : 'Moved out',
    where(row.then_close, row.then_category),
    where(row.now_close, row.now_category),
  );
}

function editChanges(row: Compared): Change[] {
  const found: Change[] = [];
  if (row.then_amount !== row.now_amount) {
    found.push(change(row, 'Amount', money(row.then_amount), money(row.now_amount)));
  }
  if (row.then_category !== row.now_category) {
    found.push(
      change(row, 'Category', forecastLabel(row.then_category), forecastLabel(row.now_category)),
    );
  }
  return found;
}

/** What happened to one deal that was in the saved week, within the period. */
function changesOfSaved(row: Compared, bucket: Bucket): Change[] {
  const before = counted(row.then_close, row.then_category, bucket);
  if (row.status === 'won') {
    return before || inBucket(row.now_close, bucket)
      ? [change(row, 'Won', money(row.then_amount), money(row.closed_amount))]
      : [];
  }
  if (row.status === 'lost') {
    return before ? [change(row, 'Lost', money(row.then_amount), '')] : [];
  }
  const now = counted(row.now_close, row.now_category, bucket);
  if (before !== now) {
    return [movedChange(row, now)];
  }
  return now ? editChanges(row) : [];
}

/** Weeks with a saved snapshot of deals the viewer sees, newest first. */
export function snapshotWeeks(db: DatabaseSync, sight: Sight): string[] {
  const rows = db
    .prepare(
      `SELECT DISTINCT s.week_of FROM deal_snapshots s JOIN deals d ON d.id = s.deal_id
       WHERE ${visibleSql(sight, 'deals', 'd')} ORDER BY s.week_of DESC LIMIT 26`,
    )
    .all() as Array<{ week_of: string }>;
  return rows.map((row) => row.week_of);
}

/** The team, owner, product and family conditions, as SQL after the sight clause and its values. */
function narrowing(
  db: DatabaseSync,
  filters: ReportFilters,
  products: { product?: string; family?: string },
): { extra: string; ownerParams: string[] } {
  const team = teamClause(db, filters.teamId, 'd');
  const clauses = team ? [`AND ${team}`] : [];
  const ownerParams: string[] = [];
  const add = (clause: string, ...values: string[]) => {
    clauses.push(`AND ${clause}`);
    ownerParams.push(...values);
  };
  if (filters.ownerId) {
    add('d.owner_id = ?', filters.ownerId);
  }
  productConditions(products, add);
  return { extra: clauses.join(' '), ownerParams };
}

/** Changes in the period's forecast since the snapshot of `week`, among deals the viewer sees. */
export function compareSection(
  db: DatabaseSync,
  sight: Sight,
  week: string,
  bucket: Bucket,
  filters: ReportFilters,
  products: { product?: string; family?: string } = {},
): Section {
  const { extra, ownerParams } = narrowing(db, filters, products);
  const saved = db
    .prepare(
      `SELECT d.id, d.name, s.expected_close_on AS then_close, s.amount_cents AS then_amount,
              s.forecast_category AS then_category, d.status, d.expected_close_on AS now_close,
              d.amount_cents AS now_amount, d.forecast_category AS now_category,
              d.closed_amount_cents AS closed_amount
       FROM deal_snapshots s JOIN deals d ON d.id = s.deal_id
       WHERE s.week_of = ? AND ${visibleSql(sight, 'deals', 'd')} ${extra}`,
    )
    .all(week, ...ownerParams) as Compared[];
  const added = db
    .prepare(
      `SELECT d.id, d.name, d.expected_close_on AS now_close, d.amount_cents AS now_amount,
              d.forecast_category AS now_category
       FROM deals d
       WHERE d.status = 'open' AND ${visibleSql(sight, 'deals', 'd')} ${extra}
         AND NOT EXISTS (SELECT 1 FROM deal_snapshots s WHERE s.week_of = ? AND s.deal_id = d.id)`,
    )
    .all(...ownerParams, week) as Compared[];
  const found = [
    ...saved.flatMap((row) => changesOfSaved(row, bucket)),
    ...added
      .filter((row) => counted(row.now_close, row.now_category, bucket))
      .map((row) => change(row, 'New', '', money(row.now_amount))),
  ].sort((left, right) => left.order - right.order || left.name.localeCompare(right.name));
  return {
    slug: 'forecast-changes',
    title: `Changes since the week of ${week}, ${bucket.label}`,
    headers: ['Deal', 'Change', 'Then', 'Now'],
    rows: found.map((item): Cell[] => [item.deal, item.change, item.before, item.after]),
    numeric: [],
    empty: 'Nothing has changed in this period since then.',
  };
}
