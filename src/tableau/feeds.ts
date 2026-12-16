import type { DatabaseSync } from 'node:sqlite';
import type { ViewFilter } from './client.ts';
import type { FactKind } from './values.ts';

export const KEY_KINDS = ['member_number', 'loan_number', 'tax_id', 'account_number'] as const;
export type KeyKind = (typeof KEY_KINDS)[number];

export const KEY_KIND_LABELS: Record<KeyKind, string> = {
  member_number: 'Member number',
  loan_number: 'Loan number',
  tax_id: 'Tax ID or EIN (kept only as a keyed hash)',
  account_number: 'Account number (kept only as a keyed hash)',
};

export type FeedRow = {
  id: string;
  name: string;
  view_id: string;
  view_name: string;
  workbook_name: string;
  view_path: string;
  key_column: string;
  key_kind: KeyKind;
  link_column: string | null;
  link_kind: 'member_number' | 'loan_number' | null;
  rm_column: string | null;
  role: 'rm_source' | 'info';
  is_primary: number;
  filters: string;
  sync_daily: number;
  sync_time: string;
  skip_non_working: number;
  active: number;
  version: number;
};

export type ColumnRow = {
  id: string;
  feed_id: string;
  source_name: string;
  column_key: string;
  label: string;
  kind: FactKind;
  show_company: number;
  show_reports: number;
  is_deposits: number;
  position: number;
};

export type RunRow = {
  id: string;
  feed_id: string;
  trigger: string;
  status: 'running' | 'ok' | 'partial' | 'failed';
  started_at: string;
  finished_at: string | null;
  rows_read: number;
  matched: number;
  changed: number;
  unchanged: number;
  unmatched: number;
  rm_unknown: number;
  rm_changed: number;
  errors: number;
  message: string;
};

export function isSensitiveKind(kind: KeyKind): boolean {
  return kind === 'tax_id' || kind === 'account_number';
}

export function listFeeds(db: DatabaseSync): FeedRow[] {
  return db.prepare('SELECT * FROM tableau_feeds ORDER BY name COLLATE NOCASE').all() as FeedRow[];
}

export function findFeed(db: DatabaseSync, id: string): FeedRow | undefined {
  return db.prepare('SELECT * FROM tableau_feeds WHERE id = ?').get(id) as FeedRow | undefined;
}

export function feedColumns(db: DatabaseSync, feedId: string): ColumnRow[] {
  return db
    .prepare('SELECT * FROM tableau_columns WHERE feed_id = ? ORDER BY position')
    .all(feedId) as ColumnRow[];
}

export function feedFilters(feed: FeedRow): ViewFilter[] {
  return JSON.parse(feed.filters) as ViewFilter[];
}

/** Said in place of a figure when a feed has never finished a sync, so nothing reads as $0. */
export const NEVER_SYNCED = 'Never synced';

/** SQL: true when the feed aliased `feed` has a finished sync (ok or partial). */
export const SYNCED_SQL = (feed: string) =>
  `EXISTS (SELECT 1 FROM tableau_runs sr WHERE sr.feed_id = ${feed}.id AND sr.status IN ('ok', 'partial'))`;

export function latestRun(db: DatabaseSync, feedId: string): RunRow | undefined {
  return db
    .prepare('SELECT * FROM tableau_runs WHERE feed_id = ? ORDER BY started_at DESC, id LIMIT 1')
    .get(feedId) as RunRow | undefined;
}

export function recentRuns(db: DatabaseSync, feedId: string, limit = 20): RunRow[] {
  return db
    .prepare('SELECT * FROM tableau_runs WHERE feed_id = ? ORDER BY started_at DESC, id LIMIT ?')
    .all(feedId, limit) as RunRow[];
}
