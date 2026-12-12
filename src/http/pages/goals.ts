import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { sightOf } from '../../auth/sight.ts';
import type { Sight } from '../../auth/sight.ts';
import { METRIC_LABELS } from '../../domain/forecast.ts';
import type { PeriodKind } from '../../domain/forecast.ts';
import { PRODUCTS, labelOf } from '../../domain/vocab.ts';
import { goalGrid, metricColumns, progressText, shiftPeriod } from '../../goals/grid.ts';
import type { GridCell, GridRow } from '../../goals/grid.ts';
import { encodeVersions } from '../../goals/form-versions.ts';
import { visibleGoals } from '../../goals/progress.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { percentOf, progressBar } from './goal-bar.ts';
import { card, csvButton, listCard, pageHeader } from './layout-widgets.ts';
import { addDetails } from './record-layout.ts';
import {
  FieldHtml,
  dateField,
  moneyField,
  postForm,
  selectField,
  table,
  textField,
  vocabOptions,
} from './widgets.ts';
import type { Option } from './widgets.ts';

export const BASE = '/goals';

export type GoalsView = { kind: PeriodKind; start: string };

export function periodLabel(view: GoalsView): string {
  const [year, month] = view.start.split('-');
  if (view.kind === 'month') {
    return new Date(`${view.start}T12:00:00Z`).toLocaleString('en-US', {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    });
  }
  return `Q${Math.floor((Number(month) - 1) / 3) + 1} ${year}`;
}

export function query(view: GoalsView): string {
  return new URLSearchParams({ period: view.kind, start: view.start }).toString();
}

export function navigation(view: GoalsView, base: string = BASE): SafeHtml {
  const other: PeriodKind = view.kind === 'month' ? 'quarter' : 'month';
  const link = (text: string, target: GoalsView) =>
    html`<a class="button tertiary small" href="${base}?${query(target)}">${text}</a>`;
  return html`<p class="actions">
    ${link('Previous', { kind: view.kind, start: shiftPeriod(view.kind, view.start, -1) })}
    <strong>${periodLabel(view)}</strong>
    ${link('Next', { kind: view.kind, start: shiftPeriod(view.kind, view.start, 1) })}
    ${link(`Show ${other}s`, { kind: other, start: view.start })}
  </p>`;
}

/** "$1,000 of $5,000", a bar and "20%" for a target above zero. */
function cellProgress(metric: string, cell: GridCell): SafeHtml {
  const text = progressText(metric, cell.actual, cell.goal.target);
  if (cell.goal.target === 0) {
    return html`${text}`;
  }
  const percent = percentOf(cell.actual, cell.goal.target);
  return html`${text}${progressBar(percent)}<span class="muted">${percent}%</span>`;
}

function gridRow(row: GridRow): SafeHtml {
  const cells = metricColumns().map((metric) => {
    const cell = row.cells.get(metric);
    return html`<td>${cell ? cellProgress(metric, cell) : ''}</td>`;
  });
  const product = row.product ? ` (${labelOf(PRODUCTS, row.product)})` : '';
  const kind = row.ownerType === 'unit' ? 'Team' : 'Banker';
  return html`<tr>
    <td>${row.ownerName}${product}</td>
    <td>${kind}</td>
    ${cells}
  </tr>`;
}

/** Who a manager may set targets for: people and teams inside their own line. */
export function ownerOptions(db: DatabaseSync, sight: Sight): Option[] {
  const inLine = (unitId: string) => sight.manages === 'all' || sight.manages.includes(unitId);
  const units = db
    .prepare('SELECT id, name FROM units WHERE archived_at IS NULL ORDER BY name COLLATE NOCASE')
    .all() as Array<{ id: string; name: string }>;
  const users = db
    .prepare(
      "SELECT id, display_name, unit_id FROM users WHERE status = 'active' ORDER BY display_name COLLATE NOCASE",
    )
    .all() as Array<{ id: string; display_name: string; unit_id: string }>;
  return [
    ...users
      .filter((user) => inLine(user.unit_id))
      .map((user) => [`user:${user.id}`, user.display_name] as const),
    ...units
      .filter((unit) => inLine(unit.id))
      .map((unit) => [`unit:${unit.id}`, `Team: ${unit.name}`] as const),
  ];
}

/** The versions of the targets on screen, so a save over a changed target is refused. */
function versionsField(encoded: string): SafeHtml {
  const draw = () => html`<input type="hidden" name="versions" value="${encoded}" />`;
  return new FieldHtml('versions', 'versions', draw);
}

function setForm(db: DatabaseSync, sight: Sight, view: GoalsView): SafeHtml {
  const metrics: Option[] = metricColumns().map((metric) => [metric, METRIC_LABELS[metric]]);
  const body = postForm(BASE, 'Save target', [
    selectField('Banker or team', 'owner', ownerOptions(db, sight), '', 'Choose'),
    selectField('Metric', 'metric', metrics, 'booked_amount'),
    selectField('Product (amount and deal metrics)', 'product', vocabOptions(PRODUCTS), '', 'All'),
    dateField('A day in the period', 'periodStart', view.start),
    selectField(
      'Period',
      'period',
      [
        ['month', 'Month'],
        ['quarter', 'Quarter'],
      ],
      view.kind,
    ),
    moneyField('Target in dollars (amounts)', 'targetDollars', null),
    textField('Target count (deals, calls, meetings)', 'targetCount', '', { max: 9 }),
    versionsField(encodeVersions(visibleGoals(db, sight))),
  ]);
  return addDetails({ id: 'set', summary: 'Set a target', formAction: BASE, body });
}

function removeForm(db: DatabaseSync, sight: Sight, view: GoalsView): SafeHtml | '' {
  const names = new Map(ownerOptions(db, sight).map(([value, label]) => [value, label]));
  const goals = visibleGoals(db, sight).filter(
    (goal) => goal.period === view.kind && goal.period_start === view.start,
  );
  const options: Option[] = goals.map((goal) => {
    const owner = names.get(`${goal.owner_type}:${goal.owner_id}`) ?? goal.owner_id;
    return [
      `${goal.id}:${goal.version}`,
      `${owner}: ${METRIC_LABELS[goal.metric as keyof typeof METRIC_LABELS]}`,
    ];
  });
  if (options.length === 0) {
    return '';
  }
  const body = postForm(`${BASE}/remove`, 'Remove target', [
    selectField('Target', 'id', options, '', 'Choose'),
  ]);
  return addDetails({
    id: 'remove',
    summary: 'Remove a target',
    formAction: `${BASE}/remove`,
    body,
  });
}

/** `/goals`: the period's targets by banker and team, with progress so far. */
export function goalsPage(db: DatabaseSync, actor: Actor, view: GoalsView): SafeHtml {
  const sight = sightOf(db, actor);
  const rows = goalGrid(db, sight, view.kind, view.start).map(gridRow);
  const headers = [
    'Banker or team',
    'Kind',
    ...metricColumns().map((metric) => METRIC_LABELS[metric]),
  ];
  const manager = actor.role === 'admin' || actor.role === 'manager';
  const gridLink = html`<a class="button small" href="${BASE}/grid?${query(view)}"
    >Edit in a grid</a
  >`;
  const editing = manager ? html`${setForm(db, sight, view)}${removeForm(db, sight, view)}` : '';
  const csv = csvButton(`${BASE}.csv?${query(view)}`);
  return layout(
    'Goals',
    html`${pageHeader('Goals', 'Targets by banker and team, and progress so far.', [
      manager ? gridLink : html``,
      csv,
    ])}
    ${card('Period', navigation(view))}
    ${listCard(table(headers, rows, 'No targets are set for this period.'))} ${editing}`,
  );
}

/** One row per target for the CSV: owner, period, metric, product, target and actual. */
export function goalsCsvRows(
  db: DatabaseSync,
  actor: Actor,
  view: GoalsView,
): Array<Array<string | number | null>> {
  const sight = sightOf(db, actor);
  const rows: Array<Array<string | number | null>> = [
    ['Banker or team', 'Kind', 'Period start', 'Metric', 'Product', 'Target', 'Actual'],
  ];
  for (const row of goalGrid(db, sight, view.kind, view.start)) {
    for (const [metric, cell] of row.cells) {
      const money = metric === 'booked_amount' || metric === 'new_pipeline_amount';
      const shown = (value: number) => (money ? (value / 100).toFixed(2) : value);
      rows.push([
        row.ownerName,
        row.ownerType === 'unit' ? 'Team' : 'Banker',
        view.start,
        METRIC_LABELS[metric as keyof typeof METRIC_LABELS],
        row.product ? labelOf(PRODUCTS, row.product) : '',
        shown(cell.goal.target),
        shown(cell.actual),
      ]);
    }
  }
  return rows;
}
