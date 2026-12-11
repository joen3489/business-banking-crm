import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../src/auth/actor.ts';
import { runCommand } from '../src/commands/index.ts';
import { openDatabase } from '../src/db/connection.ts';
import { loadFingerprintSecret, useFingerprintSecret } from '../src/domain/fingerprint.ts';
import { migrate } from '../src/db/migrate.ts';
import { seedDemo } from '../src/demo/seed.ts';
import { DEMO_TABLEAU_CONFIG, demoTableau } from '../src/demo/tableau.ts';
import { createTableauClient } from '../src/tableau/client.ts';
import { listFeeds } from '../src/tableau/feeds.ts';
import type { FeedRow } from '../src/tableau/feeds.ts';
import { syncFeed } from '../src/tableau/sync.ts';

export type Demo = { db: DatabaseSync; admin: Actor; bookId: string; loanId: string };

export const BOOK_HEADER =
  'Member Number,RM Email,Relationship Tier,Total Deposits,Total Loans,Deposit Accounts,Last Review Date,Branch';
export const LOAN_HEADER =
  'Loan Number,Borrower Tax ID,RM Name,Outstanding Balance,Risk Rating,Maturity Date';
export const BOOK_VIEW = 'view-commercial-book';
export const LOAN_VIEW = 'view-loan-portfolio';

/** A migrated demo database with its admin and the two demo feeds. */
export function setup(): Demo {
  useFingerprintSecret(loadFingerprintSecret({}, false));
  const db = openDatabase(':memory:');
  migrate(db);
  seedDemo(db);
  const row = db.prepare("SELECT id, display_name FROM users WHERE role = 'admin'").get() as {
    id: string;
    display_name: string;
  };
  const feeds = listFeeds(db);
  const bookId = feeds.find((feed) => feed.name === 'Commercial book of business')?.id ?? '';
  const loanId = feeds.find((feed) => feed.name === 'Loan portfolio')?.id ?? '';
  return { db, admin: { id: row.id, name: row.display_name, role: 'admin' }, bookId, loanId };
}

/** A fetch that serves the demo reports, except that `override` replaces one view's CSV. */
export function fetchWith(override: Record<string, string>): typeof fetch {
  return async (input, init) => {
    const url = new URL(String(input));
    const match = /\/views\/([^/]+)\/data$/.exec(url.pathname);
    const csv = match ? override[match[1] ?? ''] : undefined;
    return csv === undefined ? demoTableau.fetch(input, init) : new Response(csv);
  };
}

export function sync(
  demo: Demo,
  feedId: string,
  override: Record<string, string> = {},
  trigger: 'manual' | 'schedule' = 'manual',
) {
  const client = createTableauClient(DEMO_TABLEAU_CONFIG, fetchWith(override));
  return syncFeed(demo.db, client, feedId, trigger);
}

export function command(
  demo: Demo,
  name: string,
  input: unknown,
  expectedVersion?: number,
  actor: Actor = demo.admin,
) {
  return runCommand(demo.db, actor, {
    command: name,
    idempotencyKey: randomUUID(),
    input,
    expectedVersion,
  });
}

export function userId(db: DatabaseSync, email: string): string {
  return (db.prepare('SELECT id FROM users WHERE email = ?').get(email) as { id: string }).id;
}

export function scalar(db: DatabaseSync, sql: string, ...args: string[]): unknown {
  return Object.values((db.prepare(sql).get(...args) as Record<string, unknown>) ?? {})[0];
}

/** Every row of every table as text, to prove a value is stored nowhere. */
export function dump(db: DatabaseSync): string {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as {
    name: string;
  }[];
  return tables
    .map(({ name }) => JSON.stringify(db.prepare(`SELECT * FROM "${name}"`).all()))
    .join('\n');
}

export function companyOfMember(db: DatabaseSync, memberNumber: string): string {
  return String(
    scalar(db, 'SELECT company_id FROM memberships WHERE member_number = ?', memberNumber),
  );
}

export function ownerEmailOf(db: DatabaseSync, companyId: string): string | undefined {
  const row = db
    .prepare(
      'SELECT u.email FROM companies c LEFT JOIN users u ON u.id = c.owner_id WHERE c.id = ?',
    )
    .get(companyId) as { email: string | null } | undefined;
  return row?.email ?? undefined;
}

export function runRow(db: DatabaseSync, runId: string | null): Record<string, unknown> {
  return db.prepare('SELECT * FROM tableau_runs WHERE id = ?').get(runId ?? '') as Record<
    string,
    unknown
  >;
}

/** The input `tableauFeed.update` wants for a feed as it is now, with some fields replaced. */
export function feedUpdate(db: DatabaseSync, feed: FeedRow, over: Record<string, unknown>) {
  const columns = db
    .prepare('SELECT * FROM tableau_columns WHERE feed_id = ? ORDER BY position')
    .all(feed.id) as {
    source_name: string;
    label: string;
    kind: string;
  }[];
  return {
    id: feed.id,
    name: feed.name,
    rmColumn: feed.rm_column,
    role: feed.role,
    isPrimary: !!feed.is_primary,
    linkColumn: feed.link_column,
    linkKind: feed.link_kind,
    filters: [],
    syncDaily: false,
    syncTime: '06:15',
    skipNonWorking: false,
    active: !!feed.active,
    columns: columns.map((column) => ({
      source: column.source_name,
      label: column.label,
      kind: column.kind,
      showCompany: true,
      showReports: true,
    })),
    ...over,
  };
}

export function updateFeed(demo: Demo, feedId: string, over: Record<string, unknown>): void {
  const feed = listFeeds(demo.db).find((item) => item.id === feedId) as FeedRow;
  command(demo, 'tableauFeed.update', feedUpdate(demo.db, feed, over), feed.version);
}

/** A tableauFeed.create input for the loan report, to be overridden per test. */
export function newFeed(over: Record<string, unknown>) {
  return {
    viewName: 'x',
    name: 'x',
    viewId: LOAN_VIEW,
    workbookName: 'c',
    viewPath: '',
    keyColumn: 'Loan Number',
    keyKind: 'loan_number',
    linkColumn: null,
    linkKind: null,
    rmColumn: null,
    role: 'info',
    filters: [],
    syncDaily: false,
    syncTime: '06:15',
    skipNonWorking: false,
    isPrimary: false,
    columns: [],
    ...over,
  };
}
