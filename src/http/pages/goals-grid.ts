import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { sightOf } from '../../auth/sight.ts';
import { isMoneyMetric, METRIC_LABELS } from '../../domain/forecast.ts';
import { encodeVersions } from '../../goals/form-versions.ts';
import { goalGrid, metricColumns } from '../../goals/grid.ts';
import { visibleGoals } from '../../goals/progress.ts';
import { html, layout, registerSavedNotice } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { breadcrumb } from './record-layout.ts';
import { card, pageHeader } from './layout-widgets.ts';
import { BASE, navigation, ownerOptions, query } from './goals.ts';
import type { GoalsView } from './goals.ts';
import { postForm, table } from './widgets.ts';

registerSavedNotice('goalgrid', (params) => {
  const count = Number(params.get('changed') ?? 0);
  const noun = count === 1 ? 'target' : 'targets';
  const text =
    params.get('copied') === '1'
      ? `Copied ${count} ${noun} to the next period.`
      : `Saved. ${count} ${noun} changed.`;
  return html`<p class="notice" role="status">${text}</p>`;
});

/** The cell's input value: whole dollars for an amount, a count otherwise; empty with no target. */
function shownTarget(metric: string, target: number | undefined): string {
  if (target === undefined) {
    return '';
  }
  return String(isMoneyMetric(metric) ? target / 100 : target);
}

function inputCell(owner: string, name: string, metric: string, target: number | undefined) {
  const label = `${name}, ${METRIC_LABELS[metric as keyof typeof METRIC_LABELS]}`;
  const unit = isMoneyMetric(metric) ? 'dollars' : 'count';
  return html`<input
    class="grid-input"
    type="text"
    inputmode="decimal"
    autocomplete="off"
    name="cell|${owner}|${metric}"
    value="${shownTarget(metric, target)}"
    aria-label="${label} (${unit})"
  />`;
}

/** The grid of inputs: one row per banker or team the manager may set targets for. */
function gridTable(db: DatabaseSync, actor: Actor, view: GoalsView): SafeHtml {
  const sight = sightOf(db, actor);
  const current = new Map<string, number>();
  for (const row of goalGrid(db, sight, view.kind, view.start)) {
    for (const [metric, cell] of row.cells) {
      if (row.product === null) {
        current.set(`${cell.goal.owner_type}:${cell.goal.owner_id}|${metric}`, cell.goal.target);
      }
    }
  }
  const rows = ownerOptions(db, sight).map(([owner, name]) => {
    const cells = metricColumns().map(
      (metric) =>
        html`<td>${inputCell(owner, name, metric, current.get(`${owner}|${metric}`))}</td>`,
    );
    return html`<tr>
      <td>${name}</td>
      ${cells}
    </tr>`;
  });
  const headers = ['Banker or team', ...metricColumns().map((metric) => METRIC_LABELS[metric])];
  return table(headers, rows, 'You have no bankers or teams to set targets for.');
}

function hiddenFields(db: DatabaseSync, actor: Actor, view: GoalsView): SafeHtml {
  const versions = encodeVersions(visibleGoals(db, sightOf(db, actor)));
  return html`<input type="hidden" name="period" value="${view.kind}" />
    <input type="hidden" name="periodStart" value="${view.start}" />
    <input type="hidden" name="versions" value="${versions}" />`;
}

/** `/goals/grid`: every banker and metric of a period as inputs, saved together. */
export function goalsGridPage(db: DatabaseSync, actor: Actor, view: GoalsView): SafeHtml {
  const back = html`<a class="button tertiary small" href="${BASE}?${query(view)}"
    >Back to goals</a
  >`;
  const editor = postForm(`${BASE}/grid`, 'Save targets', [
    hiddenFields(db, actor, view),
    gridTable(db, actor, view),
  ]);
  const copy = postForm(`${BASE}/grid/copy`, 'Copy to next period', [
    html`<input type="hidden" name="period" value="${view.kind}" />
      <input type="hidden" name="periodStart" value="${view.start}" />`,
  ]);
  return layout(
    'Goals grid',
    html`${breadcrumb('Goals', `${BASE}?${query(view)}`, 'Goals grid')}
    ${pageHeader(
      'Goals grid',
      'Type a target in any cell and save once. Amounts are in dollars. Targets for one product are set from Goals.',
      [back],
    )}
    ${card('Period', navigation(view, `${BASE}/grid`))} ${card('Targets', editor)}
    ${card(
      'Next period',
      html`<p class="muted">
          Copies the targets above that are not yet set next period; it never overwrites one.
        </p>
        ${copy}`,
    )}`,
  );
}
