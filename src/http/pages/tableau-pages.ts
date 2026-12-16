import type { DatabaseSync } from 'node:sqlite';
import { TableauError, tableauOrigin } from '../../tableau/client.ts';
import type { TableauView } from '../../tableau/client.ts';
import {
  KEY_KIND_LABELS,
  NEVER_SYNCED,
  feedColumns,
  latestRun,
  listFeeds,
} from '../../tableau/feeds.ts';
import type { FeedRow } from '../../tableau/feeds.ts';
import { clientFor } from '../../tableau/runner.ts';
import type { TableauRuntime } from '../../tableau/runner.ts';
import { readTable } from '../../import/csv.ts';
import { whenTag } from './when.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { breadcrumb } from './record-layout.ts';
import { card, pageHeader, pill } from './layout-widgets.ts';
import { runPill } from './tableau-run-pill.ts';
import { feedForm } from './tableau-feed-form.ts';
import { postForm, selectField, table, textField, userOptions } from './widgets.ts';

const OFF =
  'Tableau is not turned on. Set CRM_TABLEAU=1 and the CRM_TABLEAU_* settings (see docs/tableau.md).';

function runSummary(db: DatabaseSync, feed: FeedRow): SafeHtml {
  const run = latestRun(db, feed.id);
  if (!run) {
    return html`${NEVER_SYNCED}`;
  }
  return html`${runPill(run.status)} ${whenTag(run.started_at)} · ${run.matched} matched,
  ${run.unmatched} unmatched`;
}

function feedRow(db: DatabaseSync, feed: FeedRow): SafeHtml {
  const role =
    feed.role === 'rm_source'
      ? feed.is_primary
        ? 'Manager source (primary)'
        : 'Manager source'
      : 'Information only';
  const schedule = feed.sync_daily ? `Daily ${feed.sync_time}` : 'Manual';
  return html`<tr>
    <td>
      <a href="/admin/tableau/feeds/${encodeURIComponent(feed.id)}">${feed.name}</a
      >${feed.active ? '' : pill('Paused', 'warn')}
    </td>
    <td>${feed.workbook_name} / ${feed.view_name}</td>
    <td>${KEY_KIND_LABELS[feed.key_kind].split(' (')[0]}</td>
    <td>${role}</td>
    <td>${schedule}</td>
    <td>${runSummary(db, feed)}</td>
  </tr>`;
}

type MapRow = { id: string; value_text: string; display_name: string; version: number };

type Unmapped = { value: string; n: number };

const tableauCrumb = (name: string): SafeHtml => breadcrumb('Tableau', '/admin/tableau', name);

/** Active users whose display name equals the text, ignoring case and surrounding spaces. */
function usersNamed(db: DatabaseSync, value: string): { id: string; display_name: string }[] {
  return db
    .prepare(
      "SELECT id, display_name FROM users WHERE status = 'active' AND lower(trim(display_name)) = ?",
    )
    .all(value.trim().toLowerCase()) as { id: string; display_name: string }[];
}

/** Manager values the reports carry that match no user, each with a one-click map when exactly one active user's name matches. */
function unmappedCard(db: DatabaseSync): SafeHtml | '' {
  const rows = db
    .prepare(
      `SELECT r.rm_value AS value, count(*) AS n FROM tableau_rows r
       WHERE r.rm_value IS NOT NULL AND r.rm_user_id IS NULL AND r.stale_at IS NULL
       GROUP BY lower(trim(r.rm_value)) ORDER BY lower(trim(r.rm_value))`,
    )
    .all() as Unmapped[];
  if (rows.length === 0) {
    return '';
  }
  const lines = rows.map((row) => {
    const matches = usersNamed(db, row.value);
    const [only] = matches;
    const suggestion =
      only && matches.length === 1
        ? postForm(
            '/admin/tableau/rm',
            `Map to ${only.display_name}?`,
            [
              html`<input type="hidden" name="value" value="${row.value}" />`,
              html`<input type="hidden" name="userId" value="${only.id}" />`,
            ],
            undefined,
            { variant: 'secondary' },
          )
        : html`<span class="muted">No single user has this name. Use the form below.</span>`;
    return html`<tr>
      <td>${row.value}</td>
      <td>${row.n}</td>
      <td>${suggestion}</td>
    </tr>`;
  });
  return html`<h3>Values with no CRM user</h3>
    ${table(['Value in the report', 'Rows', ''], lines, '')}`;
}

function mappingCard(db: DatabaseSync, mapped: string): SafeHtml {
  const rows = db
    .prepare(
      `SELECT m.id, m.value_text, u.display_name, m.version FROM tableau_rm_map m
       JOIN users u ON u.id = m.user_id ORDER BY m.value_text`,
    )
    .all() as MapRow[];
  const list = table(
    ['Tableau value', 'CRM user', ''],
    rows.map(
      (row) =>
        html`<tr>
          <td>${row.value_text}</td>
          <td>${row.display_name}</td>
          <td>
            ${postForm(`/admin/tableau/rm/${encodeURIComponent(row.id)}/remove`, 'Remove', [], row.version)}
          </td>
        </tr>`,
    ),
    'No mappings yet. A value is matched to a user by email first; map the ones that are not emails.',
  );
  const add = postForm('/admin/tableau/rm', 'Save mapping', [
    textField('Value in the report', 'value', '', { required: true, max: 200 }),
    selectField('CRM user', 'userId', userOptions(db), ''),
  ]);
  const saved = mapped
    ? html`<p class="notice" role="status">
        Saved. The mapping is in the list below; the next sync uses it.
      </p>`
    : '';
  return card('Relationship manager mapping', html`${saved}${unmappedCard(db)}${list}${add}`);
}

/** Settings, Tableau: whether it is on, the feeds with their last run, and the manager mapping. */
export function tableauHomePage(
  db: DatabaseSync,
  runtime: TableauRuntime | undefined,
  mapped = '',
): SafeHtml {
  const feeds = listFeeds(db);
  const status = runtime
    ? html`<p>
        Connected to
        ${tableauOrigin(runtime.config)}${runtime.config.site ? ` (site ${runtime.config.site})` : ''}
        as a read-only service account.
      </p>`
    : html`<p>${OFF}</p>`;
  const drift = html`<a class="button tertiary" href="/reports/tableau-drift">Drift report</a>`;
  const add = runtime
    ? html`<a class="button primary" href="/admin/tableau/views">Add a feed</a> ${drift}`
    : drift;
  const headers = ['Feed', 'Report', 'Key', 'Role', 'Schedule', 'Last sync'];
  return layout(
    'Tableau',
    html`${pageHeader('Tableau', 'Existing reports pulled into the CRM: figures on each client and the official relationship manager.', add)}
    ${card('Connection', status)}
    ${card(
      'Feeds',
      table(
        headers,
        feeds.map((feed) => feedRow(db, feed)),
        'No feeds yet.',
      ),
    )}
    ${mappingCard(db, mapped)}`,
  );
}

function viewRow(view: TableauView): SafeHtml {
  const query = new URLSearchParams({
    view: view.id,
    name: view.name,
    workbook: view.workbookName,
    path: view.contentUrl.replace('/sheets/', '/'),
  });
  return html`<tr>
    <td>${view.workbookName}</td>
    <td>${view.name}</td>
    <td><a href="/admin/tableau/feeds/new?${query.toString()}">Use this report</a></td>
  </tr>`;
}

function failed(error: unknown): SafeHtml {
  const text =
    error instanceof TableauError ? error.message : 'The CRM could not read from Tableau.';
  return html`<p class="notice error" role="alert">${text}</p>`;
}

/** The picker: reports in Tableau whose name, or workbook name, contains the search text. */
export async function tableauViewsPage(runtime: TableauRuntime, search: string): Promise<SafeHtml> {
  const client = clientFor(runtime);
  let body: SafeHtml;
  try {
    const views = await client.listViews(search);
    body = table(
      ['Workbook', 'Report', ''],
      views.slice(0, 100).map(viewRow),
      'No report matches.',
    );
  } catch (error) {
    body = failed(error);
  } finally {
    await client.signOut();
  }
  const form = html`<form method="get" action="/admin/tableau/views">
    <label
      >Search by report or workbook name <input name="q" value="${search}" maxlength="100"
    /></label>
    <button type="submit">Search</button>
  </form>`;
  return layout(
    'Choose a report',
    html`${tableauCrumb('Choose a report')}${pageHeader('Choose a report', 'Pick an existing report. Nothing is kept until you choose its columns.')}${card('Search', form)}${card('Reports', body)}`,
  );
}

export type PickedView = { id: string; name: string; workbook: string; path: string };

/** The new feed form for a picked report, with the report's columns read live. */
export async function tableauNewFeedPage(
  runtime: TableauRuntime,
  view: PickedView,
): Promise<SafeHtml> {
  const client = clientFor(runtime);
  try {
    const headers = readTable(await client.viewCsv(view.id, [])).headers;
    const carried = {
      viewId: view.id,
      viewName: view.name,
      workbookName: view.workbook,
      viewPath: view.path,
    };
    const form = feedForm({
      action: '/admin/tableau/feeds',
      button: 'Create feed',
      headers,
      columns: [],
      name: view.name,
      carried,
    });
    return layout(
      'New feed',
      html`${tableauCrumb('New feed')}${pageHeader('New feed', `${view.workbook} / ${view.name}`)}${form}`,
    );
  } catch (error) {
    return layout(
      'New feed',
      html`${tableauCrumb('New feed')}${pageHeader('New feed')}${failed(error)}`,
    );
  } finally {
    await client.signOut();
  }
}

/** The edit form for an existing feed; if Tableau cannot be read, the columns already kept are offered. */
export async function tableauEditFeedPage(
  db: DatabaseSync,
  runtime: TableauRuntime | undefined,
  feed: FeedRow,
): Promise<SafeHtml> {
  const columns = feedColumns(db, feed.id);
  let headers = [
    feed.key_column,
    ...(feed.rm_column ? [feed.rm_column] : []),
    ...columns.map((column) => column.source_name),
  ];
  let problem: SafeHtml | '' = '';
  if (runtime) {
    const client = clientFor(runtime);
    try {
      headers = readTable(await client.viewCsv(feed.view_id, [])).headers;
    } catch (error) {
      problem = failed(error);
    } finally {
      await client.signOut();
    }
  }
  const action = `/admin/tableau/feeds/${encodeURIComponent(feed.id)}`;
  const form = feedForm({
    action,
    button: 'Save feed',
    headers: [...new Set(headers)],
    columns,
    feed,
    name: feed.name,
  });
  const crumb = breadcrumb('Tableau', '/admin/tableau', 'Edit', {
    label: feed.name,
    href: `/admin/tableau/feeds/${encodeURIComponent(feed.id)}`,
  });
  return layout('Edit feed', html`${crumb}${pageHeader(`Edit ${feed.name}`)}${problem}${form}`);
}
