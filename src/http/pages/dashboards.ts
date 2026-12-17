import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { sightOf } from '../../auth/sight.ts';
import {
  MAX_TILES,
  listDashboards,
  loadDashboard,
  mayChangeDashboard,
  shareableUnits,
  tilesOf,
} from '../../domain/dashboards.ts';
import type { Dashboard, Tile } from '../../domain/dashboards.ts';
import { listSavedReports } from '../../reports/builder-saved.ts';
import { starButton } from '../favorites.ts';
import { html, layout, registerSavedNotice } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { dashboardPath } from '../paths.ts';
import { GONE, runTile, tileBody } from './dashboard-tiles.ts';
import { card, pageHeader } from './layout-widgets.ts';
import { breadcrumb, emptyRow, recordTitle } from './record-layout.ts';
import { postForm, selectField, textField } from './widgets.ts';
import type { Option } from './widgets.ts';

export const DASHBOARDS_PATH = '/dashboards';
export { dashboardPath };

const DISPLAY_OPTIONS: Option[] = [
  ['number', 'Number'],
  ['bars', 'Bars'],
  ['table', 'Table (first 10 rows)'],
];

const NOTICES: Record<string, string> = {
  created: 'Saved. Add reports below.',
  renamed: 'Saved. Dashboard renamed.',
  shared: 'Saved. The team now sees this dashboard.',
  unshared: 'Saved. Only you see this dashboard.',
  added: 'Saved. Report added to the dashboard.',
  moved: 'Saved. Report moved.',
  removed: 'Saved. Report removed from the dashboard.',
  archived: 'Dashboard deleted.',
};

registerSavedNotice('dashboard', (query) => {
  const text = NOTICES[query.get('done') ?? ''] ?? 'Saved.';
  return html`<p class="notice" role="status">${text}</p>`;
});

function teamOptions(db: DatabaseSync, actor: Actor): Option[] {
  return shareableUnits(db, actor, sightOf(db, actor)).map((unit) => [unit.id, unit.name] as const);
}

function sharedLine(dashboard: Dashboard, actor: Actor): string {
  const whose = dashboard.owner_id === actor.id ? 'Mine' : dashboard.owner_name;
  return dashboard.shared_unit_name
    ? `${whose} · Shared with ${dashboard.shared_unit_name}`
    : `${whose} · Only the owner`;
}

function createForm(db: DatabaseSync, actor: Actor): SafeHtml {
  return postForm(DASHBOARDS_PATH, 'Create dashboard', [
    textField('Name', 'name', '', { max: 80, required: true }),
    selectField('Share with team', 'sharedUnitId', teamOptions(db, actor), '', 'Only me'),
  ]);
}

/** `/dashboards`: the dashboards a person sees, and a form to make one. */
export function dashboardsPage(db: DatabaseSync, actor: Actor): SafeHtml {
  const items = listDashboards(db, actor).map(
    (dashboard) =>
      html`<li>
        <a class="report-link" href="${dashboardPath(dashboard.id)}">${dashboard.name}</a>
        <div class="sub">${sharedLine(dashboard, actor)}</div>
      </li>`,
  );
  const list = items.length
    ? html`<ul class="report-list">
        ${items}
      </ul>`
    : html`<p class="sub">No dashboards yet.</p>`;
  return layout(
    'Dashboards',
    html`${pageHeader('Dashboards', 'Saved reports on one page, as numbers, bars or short tables.')}
    ${card('Dashboards', list)} ${card('New dashboard', createForm(db, actor))}`,
  );
}

function tileTools(dashboard: Dashboard, tile: Tile, count: number): SafeHtml {
  const base = dashboardPath(dashboard.id, `/tiles/${encodeURIComponent(tile.id)}`);
  const move = (direction: 'up' | 'down', label: string) =>
    postForm(
      `${base}/move`,
      label,
      [html`<input type="hidden" name="direction" value="${direction}" />`],
      tile.version,
      { small: true, variant: 'secondary' },
    );
  return html`<details class="dash-tools">
    <summary>Arrange</summary>
    ${tile.position > 0 ? move('up', 'Move up') : ''}
    ${tile.position < count - 1 ? move('down', 'Move down') : ''}
    ${postForm(`${base}/remove`, 'Remove', [], tile.version, { small: true })}
  </details>`;
}

function tileCard(db: DatabaseSync, actor: Actor, dashboard: Dashboard, tiles: Tile[]) {
  const writable = mayChangeDashboard(actor, dashboard);
  return (tile: Tile): SafeHtml => {
    const ran = runTile(db, actor, tile);
    const tools = writable ? tileTools(dashboard, tile, tiles.length) : '';
    if (ran.kind !== 'ran') {
      const why = ran.kind === 'gone' ? GONE : `This report could not run: ${ran.message}`;
      return html`<section class="card dash-tile dash-gap">
        <h2>Report unavailable</h2>
        <div class="card-body">
          <p class="muted">${why}</p>
          ${tools}
        </div>
      </section>`;
    }
    const href = `/reports/saved/${encodeURIComponent(ran.report.id)}`;
    return html`<section class="card dash-tile dash-${tile.display}">
      <h2><a href="${href}">${ran.report.name}</a></h2>
      <div class="card-body">${tileBody(ran, tile.display)}${tools}</div>
    </section>`;
  };
}

function addTileForm(db: DatabaseSync, actor: Actor, dashboard: Dashboard): SafeHtml {
  const reports: Option[] = listSavedReports(db, actor).map(
    (report) => [report.id, report.name] as const,
  );
  if (reports.length === 0) {
    return html`<p class="sub">
      Save a report in the <a href="/reports/builder">report builder</a> first.
    </p>`;
  }
  return postForm(dashboardPath(dashboard.id, '/tiles'), 'Add to dashboard', [
    selectField('Saved report', 'savedReportId', reports, '', 'Choose a report'),
    selectField('Show as', 'display', DISPLAY_OPTIONS, 'number'),
  ]);
}

function manageCard(db: DatabaseSync, actor: Actor, dashboard: Dashboard, full: boolean): SafeHtml {
  const base = dashboardPath(dashboard.id);
  const add = full
    ? html`<p class="sub">A dashboard holds ${MAX_TILES} reports at most.</p>`
    : addTileForm(db, actor, dashboard);
  const rename = postForm(
    `${base}/rename`,
    'Rename',
    [textField('Name', 'name', dashboard.name, { max: 80, required: true })],
    dashboard.version,
  );
  const teams = teamOptions(db, actor);
  const share = postForm(
    `${base}/share`,
    'Save sharing',
    [
      selectField(
        'Share with team',
        'sharedUnitId',
        teams,
        dashboard.shared_unit_id ?? '',
        'Only me',
      ),
    ],
    dashboard.version,
  );
  const archive = postForm(`${base}/archive`, 'Delete dashboard', [], dashboard.version, {
    variant: 'danger',
    confirm: true,
  });
  return card(
    'Add a report',
    html`${add}
      <details class="dash-tools">
        <summary>Rename, share or delete</summary>
        ${rename}${share}${archive}
      </details>`,
  );
}

/** `/dashboards/:id`: each tile runs its saved report as the viewer; a gap never stops the page. */
export function dashboardPage(db: DatabaseSync, actor: Actor, id: string): SafeHtml {
  const dashboard = loadDashboard(db, actor, id);
  const tiles = tilesOf(db, dashboard.id);
  const body = tiles.length
    ? html`<div class="dash-grid">${tiles.map(tileCard(db, actor, dashboard, tiles))}</div>`
    : emptyRow('No reports on this dashboard yet.');
  const manage = mayChangeDashboard(actor, dashboard)
    ? manageCard(db, actor, dashboard, tiles.length >= MAX_TILES)
    : '';
  return layout(
    recordTitle('Dashboard', dashboard.name),
    html`${breadcrumb('Dashboards', DASHBOARDS_PATH, dashboard.name)}
    ${pageHeader(
      dashboard.name,
      `${sharedLine(dashboard, actor)}. Each figure is what you can see.`,
      undefined,
      starButton(db, actor, 'dashboard', dashboard.id),
    )}
    ${body} ${manage}`,
  );
}
