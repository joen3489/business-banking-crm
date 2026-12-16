import type { DatabaseSync } from 'node:sqlite';
import { visibleSql } from '../auth/scope.ts';
import { sightOf } from '../auth/sight.ts';
import type { Sight } from '../auth/sight.ts';
import { addDays } from '../domain/key-dates.ts';
import { shortDate } from '../insights/format.ts';
import { companyPath } from '../http/paths.ts';
import { loanWallSql } from '../tableau/facts-sql.ts';
import { NEVER_SYNCED, SYNCED_SQL } from '../tableau/feeds.ts';
import type { Cell, ReportContext, Section } from './table.ts';

const UNASSIGNED = 'unassigned';

/** A client is a member company, or a company a live Tableau row lists; archived ones are left out. */
const CLIENT = `c.archived_at IS NULL AND (c.lifecycle = 'member' OR EXISTS (
  SELECT 1 FROM tableau_rows br WHERE br.company_id = c.id AND br.stale_at IS NULL))`;

type Client = {
  id: string;
  legal_name: string;
  owner_id: string | null;
  owner_name: string | null;
  member_number: string | null;
};

type MoneyColumn = {
  feed_id: string;
  column_key: string;
  label: string;
  feed_name: string;
  synced: number;
};

type Book = {
  client: Client;
  money: Map<string, number>;
  deals: number;
  cents: number;
  weighted: number;
  activities: number;
};

const columnId = (feedId: string, columnKey: string) => `${feedId}:${columnKey}`;

/** The money columns feeds keep for reports, each with the name of the feed it comes from. */
function moneyColumns(db: DatabaseSync): MoneyColumn[] {
  return db
    .prepare(
      `SELECT c.feed_id, c.column_key, c.label, d.name AS feed_name, ${SYNCED_SQL('d')} AS synced
       FROM tableau_columns c
       JOIN tableau_feeds d ON d.id = c.feed_id WHERE c.kind = 'money' AND c.show_reports = 1
       ORDER BY d.name COLLATE NOCASE, c.position`,
    )
    .all() as MoneyColumn[];
}

/** One line naming each feed behind a Tableau column and the date its report last listed a client. */
function legend(db: DatabaseSync, columns: MoneyColumn[]): string {
  const seen = db.prepare(
    'SELECT max(last_seen_at) AS at FROM tableau_rows WHERE feed_id = ? AND stale_at IS NULL',
  );
  const feeds = [...new Map(columns.map((column) => [column.feed_id, column.feed_name]))];
  const synced = new Set(columns.filter((column) => column.synced).map((column) => column.feed_id));
  const named = feeds.map(([feedId, name]) => {
    const at = (seen.get(feedId) as { at: string | null }).at;
    if (!synced.has(feedId)) {
      return `${name} (never synced)`;
    }
    return at ? `${name} (as of ${shortDate(at)})` : `${name} (no rows yet)`;
  });
  const tableau = named.length ? `Tableau columns come from ${named.join('; ')}. ` : '';
  return `${tableau}Open deals on their clients counts deals by the client's relationship manager; the Today page's team pipeline counts deals by deal owner.`;
}

function clientsOf(db: DatabaseSync): Map<string, Book> {
  const rows = db
    .prepare(
      `SELECT c.id, c.legal_name, c.owner_id, u.display_name AS owner_name,
         (SELECT m.member_number FROM memberships m WHERE m.company_id = c.id AND m.closed_on IS NULL AND m.archived_at IS NULL
          ORDER BY m.member_number LIMIT 1) AS member_number
       FROM companies c LEFT JOIN users u ON u.id = c.owner_id WHERE ${CLIENT}
       ORDER BY c.legal_name COLLATE NOCASE, c.id`,
    )
    .all() as Client[];
  const books = rows.map((client) => [
    client.id,
    { client, money: new Map<string, number>(), deals: 0, cents: 0, weighted: 0, activities: 0 },
  ]);
  return new Map(books as Array<[string, Book]>);
}

function addMoney(db: DatabaseSync, sight: Sight, books: Map<string, Book>): void {
  const wall = loanWallSql('f', 'd.key_kind', sight);
  const rows = db
    .prepare(
      `SELECT f.company_id, f.feed_id, f.column_key, sum(f.sort_value) AS total
       FROM client_facts f JOIN tableau_feeds d ON d.id = f.feed_id
       JOIN tableau_rows r ON r.feed_id = f.feed_id AND r.key_text = f.row_key
       JOIN tableau_columns k ON k.feed_id = f.feed_id AND k.column_key = f.column_key
       WHERE k.kind = 'money' AND k.show_reports = 1 AND r.stale_at IS NULL AND ${wall}
       GROUP BY f.company_id, f.feed_id, f.column_key`,
    )
    .all() as Array<{ company_id: string; feed_id: string; column_key: string; total: number }>;
  for (const row of rows) {
    books.get(row.company_id)?.money.set(columnId(row.feed_id, row.column_key), row.total);
  }
}

function addPipeline(db: DatabaseSync, sight: Sight, books: Map<string, Book>): void {
  const rows = db
    .prepare(
      `SELECT d.company_id, count(*) AS n, coalesce(sum(d.amount_cents), 0) AS cents,
         coalesce(sum(CAST(ROUND(coalesce(d.amount_cents, 0) * d.probability_bps / 10000.0) AS INTEGER)), 0) AS weighted
       FROM deals d WHERE d.status = 'open' AND ${visibleSql(sight, 'deals', 'd')}
       GROUP BY d.company_id`,
    )
    .all() as Array<{ company_id: string; n: number; cents: number; weighted: number }>;
  for (const row of rows) {
    const book = books.get(row.company_id);
    if (book) {
      Object.assign(book, { deals: row.n, cents: row.cents, weighted: row.weighted });
    }
  }
}

/** Activities the viewer sees, logged in the last 30 days against the company or one of its deals. */
function addActivity(db: DatabaseSync, sight: Sight, today: string, books: Map<string, Book>) {
  const rows = db
    .prepare(
      `SELECT coalesce(al.company_id, ad.company_id) AS company_id, count(DISTINCT a.id) AS n
       FROM activities a JOIN activity_links al ON al.activity_id = a.id
       LEFT JOIN deals ad ON ad.id = al.deal_id AND ${visibleSql(sight, 'deals', 'ad')}
       WHERE a.hidden_at IS NULL AND a.occurred_at >= ? AND ${visibleSql(sight, 'activities', 'a')}
         AND coalesce(al.company_id, ad.company_id) IS NOT NULL
       GROUP BY 1`,
    )
    .all(addDays(today, -30)) as Array<{ company_id: string; n: number }>;
  for (const row of rows) {
    const book = books.get(row.company_id);
    if (book) {
      book.activities = row.n;
    }
  }
}

/** A column's figure, or "Never synced" for a feed that has never finished a sync. */
function moneyCell(column: MoneyColumn, cents: number): Cell {
  return column.synced ? { cents } : NEVER_SYNCED;
}

function moneyCells(book: Book, columns: MoneyColumn[]): Cell[] {
  return columns.map((column) =>
    moneyCell(column, book.money.get(columnId(column.feed_id, column.column_key)) ?? 0),
  );
}

function sum(books: Book[], pick: (book: Book) => number): number {
  return books.reduce((total, book) => total + pick(book), 0);
}

function managerRows(books: Book[], columns: MoneyColumn[]): Cell[][] {
  const groups = new Map<string, Book[]>();
  for (const book of books) {
    const key = book.client.owner_id ?? UNASSIGNED;
    groups.set(key, [...(groups.get(key) ?? []), book]);
  }
  const nameOf = ([key, group]: [string, Book[]]) =>
    key === UNASSIGNED ? '\uffff' : (group[0]?.client.owner_name ?? '').toLowerCase();
  const ordered = [...groups].sort((left, right) => nameOf(left).localeCompare(nameOf(right)));
  return ordered.map(([key, group]) => [
    {
      text: group[0]?.client.owner_name ?? 'Unassigned',
      href: `/reports/book-of-business?rm=${encodeURIComponent(key)}`,
    },
    group.length,
    ...columns.map((column) =>
      moneyCell(
        column,
        sum(group, (book) => book.money.get(columnId(column.feed_id, column.column_key)) ?? 0),
      ),
    ),
    sum(group, (book) => book.deals),
    { cents: sum(group, (book) => book.cents) },
    { cents: sum(group, (book) => book.weighted) },
    sum(group, (book) => book.activities),
  ]);
}

function clientRows(books: Book[], columns: MoneyColumn[]): Cell[][] {
  return books.map((book) => [
    { text: book.client.legal_name, href: companyPath(book.client.id) },
    book.client.member_number,
    ...moneyCells(book, columns),
    book.deals,
    { cents: book.cents },
    { cents: book.weighted },
    book.activities,
  ]);
}

/**
 * One row per relationship manager over their clients: how many, the sums of the money columns the
 * feeds keep, open pipeline (count, amount, weighted) and activity in the last 30 days. `?rm=<id>`
 * adds that manager's clients. Tableau sums leave out loans in teams the viewer cannot see, and
 * pipeline and activity count only what the viewer sees.
 */
export function bookOfBusinessSections(context: ReportContext): Section[] {
  const { db, actor, today, params } = context;
  const sight = sightOf(db, actor);
  const books = clientsOf(db);
  addMoney(db, sight, books);
  addPipeline(db, sight, books);
  addActivity(db, sight, today, books);
  const columns = moneyColumns(db);
  const all = [...books.values()];
  const tail = [
    'Open deals on their clients',
    'Open amount',
    'Weighted amount',
    'Activities (30 days)',
  ];
  const moneyHeaders = columns.map((column) => column.label);
  const moneyNotes = columns.map((column) => column.feed_name);
  const blanks = (length: number) => Array<string>(length).fill('');
  const note = legend(db, columns);
  const numericFrom = (start: number, length: number) =>
    Array.from({ length }, (_unused, index) => index + start);
  const sections: Section[] = [
    {
      slug: 'managers',
      title: 'Relationship managers',
      headers: ['Relationship manager', 'Clients', ...moneyHeaders, ...tail],
      headerNotes: [...blanks(2), ...moneyNotes],
      note,
      rows: managerRows(all, columns),
      numeric: numericFrom(2, moneyHeaders.length + 5),
      empty: 'No clients yet.',
    },
  ];
  const chosen = params.get('rm');
  if (chosen) {
    const mine = all.filter((book) => (book.client.owner_id ?? UNASSIGNED) === chosen);
    const name = mine[0]?.client.owner_name ?? 'Unassigned';
    sections.push({
      slug: 'clients',
      title: `Clients of ${name}`,
      headers: ['Client', 'Member number', ...moneyHeaders, ...tail],
      headerNotes: [...blanks(2), ...moneyNotes],
      note,
      rows: clientRows(mine, columns),
      numeric: numericFrom(3, moneyHeaders.length + 4),
      empty: 'This manager has no clients.',
    });
  }
  return sections;
}

/**
 * The sum of every money column the feeds keep for reports, over the same clients as the book, one
 * row per feed column, with the legend naming each feed and its as-of date. Loans in teams the
 * viewer cannot see are left out.
 */
export function tableauTotals(db: DatabaseSync, sight: Sight): { rows: Cell[][]; note: string } {
  const wall = loanWallSql('f', 'd.key_kind', sight);
  const totals = db
    .prepare(
      `SELECT f.feed_id, f.column_key, sum(f.sort_value) AS total
       FROM client_facts f JOIN tableau_feeds d ON d.id = f.feed_id
       JOIN companies c ON c.id = f.company_id AND ${CLIENT}
       JOIN tableau_rows r ON r.feed_id = f.feed_id AND r.key_text = f.row_key
       JOIN tableau_columns k ON k.feed_id = f.feed_id AND k.column_key = f.column_key
       WHERE k.kind = 'money' AND k.show_reports = 1 AND r.stale_at IS NULL AND ${wall}
       GROUP BY f.feed_id, f.column_key`,
    )
    .all() as Array<{ feed_id: string; column_key: string; total: number }>;
  const byColumn = new Map(totals.map((row) => [columnId(row.feed_id, row.column_key), row.total]));
  const columns = moneyColumns(db);
  const rows = columns.map((column): Cell[] => [
    column.feed_name,
    column.label,
    moneyCell(column, byColumn.get(columnId(column.feed_id, column.column_key)) ?? 0),
  ]);
  return { rows, note: legend(db, columns) };
}
