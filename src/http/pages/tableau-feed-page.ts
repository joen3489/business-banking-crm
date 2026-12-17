import type { DatabaseSync } from 'node:sqlite';
import { holdingsCard } from './tableau-holdings-card.ts';
import { whenTag } from './when.ts';
import { AppError } from '../../errors.ts';
import {
  KEY_KIND_LABELS,
  NEVER_SYNCED,
  feedColumns,
  findFeed,
  latestRun,
  recentRuns,
} from '../../tableau/feeds.ts';
import type { ColumnRow, FeedRow, RunRow } from '../../tableau/feeds.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { card, pageHeader } from './layout-widgets.ts';
import { runPill } from './tableau-run-pill.ts';
import { breadcrumb, summaryList } from './record-layout.ts';
import { companyOptions, postForm, selectField, table, userOptions } from './widgets.ts';
import { factText } from '../../tableau/fact-text.ts';

function runRow(run: RunRow): SafeHtml {
  const cells = [
    run.rows_read,
    run.matched,
    run.changed,
    run.unchanged,
    run.unmatched,
    run.rm_unknown,
    run.rm_changed,
    run.errors,
  ];
  return html`<tr>
    <td>${whenTag(run.started_at)}</td>
    <td>${run.trigger === 'schedule' ? 'Scheduled' : 'Sync now'}</td>
    <td>${runPill(run.status)}</td>
    ${cells.map((cell) => html`<td>${cell}</td>`)}
    <td>${run.message}</td>
  </tr>`;
}

type OpenRow = { id: string; key_display: string; payload: string; version: number };

/** Report rows from the last run that no client matched, each with the kept columns and a link form. */
function unmatchedCard(db: DatabaseSync, feed: FeedRow, columns: ColumnRow[]): SafeHtml {
  const run = latestRun(db, feed.id);
  const rows = db
    .prepare(
      `SELECT r.id, r.key_display, s.payload, r.version FROM tableau_rows r
       JOIN source_records s ON s.id = r.source_record_id
       WHERE r.feed_id = ? AND r.company_id IS NULL AND r.last_seen_run_id = ? AND r.stale_at IS NULL
       ORDER BY r.key_display LIMIT 50`,
    )
    .all(feed.id, run?.id ?? '') as OpenRow[];
  const labels = new Map(columns.map((column) => [column.column_key, column.label]));
  const body = rows.map((row) => {
    const kept = (JSON.parse(row.payload) as { columns: Record<string, string> }).columns;
    const text = Object.entries(kept)
      .map(
        ([key, value]) =>
          `${labels.get(key) ?? key}: ${factText(value, feed.key_kind === 'loan_number')}`,
      )
      .join(' · ');
    const link = postForm(
      `/admin/tableau/rows/${encodeURIComponent(row.id)}/link`,
      'Link to company',
      [selectField('Company', 'companyId', companyOptions(db), '', 'Choose a company')],
    );
    return html`<tr>
      <td>${row.key_display}</td>
      <td>${text}</td>
      <td>${link}</td>
    </tr>`;
  });
  const empty = run ? 'Every row in the last sync matched a client.' : NEVER_SYNCED;
  return card('Rows no client matched', table(['Key', 'Kept columns', 'Link'], body, empty));
}

type Unmapped = { rm_value: string; n: number };

/** Manager values the CRM could not turn into a user, for the admin to map. No guessing from names. */
function unmappedCard(db: DatabaseSync, feed: FeedRow): SafeHtml {
  const rows = db
    .prepare(
      `SELECT rm_value, count(*) AS n FROM tableau_rows
       WHERE feed_id = ? AND rm_value IS NOT NULL AND rm_user_id IS NULL AND stale_at IS NULL
       GROUP BY rm_value ORDER BY rm_value LIMIT 50`,
    )
    .all(feed.id) as Unmapped[];
  const body = rows.map((row) => {
    const form = postForm('/admin/tableau/rm', 'Map', [
      html`<input type="hidden" name="value" value="${row.rm_value}" />`,
      selectField('CRM user', 'userId', userOptions(db), ''),
    ]);
    return html`<tr>
      <td>${row.rm_value}</td>
      <td>${row.n}</td>
      <td>${form}</td>
    </tr>`;
  });
  return card(
    'Managers the CRM does not know',
    table(
      ['Value in the report', 'Rows', 'Map to a user'],
      body,
      'Every manager in the report is a CRM user.',
    ),
  );
}

function settingsCard(feed: FeedRow, columns: ColumnRow[]): SafeHtml {
  const role =
    feed.role === 'rm_source'
      ? 'Official relationship manager source (Tableau wins)'
      : 'Information only';
  return card(
    'Settings',
    html`${summaryList([
        { label: 'Report', value: `${feed.workbook_name} / ${feed.view_name}` },
        { label: 'Key', value: `${feed.key_column} (${KEY_KIND_LABELS[feed.key_kind]})` },
        { label: 'Manager column', value: feed.rm_column ?? 'None' },
        { label: 'Role', value: feed.is_primary ? `${role}, primary` : role },
        {
          label: 'Schedule',
          value: feed.sync_daily
            ? `Daily at ${feed.sync_time}${feed.skip_non_working ? ', working days only' : ''}`
            : 'Manual',
        },
        {
          label: 'Kept columns',
          value: columns.map((column) => column.label).join(', ') || 'None',
        },
      ])} <a href="/admin/tableau/feeds/${encodeURIComponent(feed.id)}/edit">Edit feed</a>`,
  );
}

export function tableauFeedPage(db: DatabaseSync, id: string, canSync: boolean): SafeHtml {
  const feed = findFeed(db, id);
  if (!feed) {
    throw new AppError(404, 'Feed not found');
  }
  const columns = feedColumns(db, id);
  const sync = canSync
    ? postForm(`/admin/tableau/feeds/${encodeURIComponent(id)}/sync`, 'Sync now', [])
    : html``;
  const headers = [
    'Started',
    'How',
    'Result',
    'Rows',
    'Matched',
    'Changed',
    'Unchanged',
    'Unmatched',
    'Manager unknown',
    'Manager changed',
    'Errors',
    'Note',
  ];
  const runs = table(headers, recentRuns(db, id).map(runRow), 'This feed has not run yet.');
  return layout(
    feed.name,
    html`${breadcrumb('Tableau', '/admin/tableau', feed.name)}
    ${pageHeader(feed.name, `${feed.workbook_name} / ${feed.view_name}`, sync)}
    ${settingsCard(feed, columns)} ${card('Last 20 runs', runs)} ${unmatchedCard(db, feed, columns)}
    ${unmappedCard(db, feed)} ${holdingsCard(db, feed.id, columns)}`,
  );
}
