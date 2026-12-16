import { formatTileDollars, formatWholeDollars } from '../../money.ts';
import type { Summary } from '../../reports/summary.ts';
import { sectionTable } from './report-shell.ts';
import { chartFigure } from '../chart-svg.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath, dealPath } from '../paths.ts';
import { percentOf } from './goal-bar.ts';
import { card, pageHeader, statTiles } from './layout-widgets.ts';
import type { StatTile } from './layout-widgets.ts';
import { dateTag } from './when.ts';
import { table } from './widgets.ts';

export const SUMMARY_PATH = '/reports/summary';

function scopeSwitch(summary: Summary): SafeHtml {
  if (!summary.canSeeAll) {
    return html``;
  }
  const link = (scope: string, label: string, current: boolean) =>
    html`<a href="${SUMMARY_PATH}?scope=${scope}" aria-current="${current ? 'true' : 'false'}"
      >${label}</a
    >`;
  return html`<div class="scope-switch" role="group" aria-label="Whose figures">
    ${link('team', 'Team', !summary.showingAll)} ${link('all', 'All', summary.showingAll)}
  </div>`;
}

function quarterTiles(summary: Summary): StatTile[] {
  const { goal, totals } = summary;
  const closed: StatTile = {
    label: 'Closed this quarter',
    value: formatTileDollars(totals.won),
    note: goal === null ? 'no goal set' : `${percentOf(totals.won, goal)}% of goal`,
    progress: goal === null ? undefined : percentOf(totals.won, goal),
  };
  return [
    {
      label: `Goal for ${summary.goalOwner}`,
      value: goal === null ? 'None' : formatTileDollars(goal),
      note: [summary.quarter.label, summary.goalNote].filter(Boolean).join(' '),
    },
    closed,
    { label: 'Commit', value: formatTileDollars(totals.commit) },
    { label: 'Pipeline', value: formatTileDollars(totals.pipeline) },
    {
      label: 'Stuck deals',
      value: summary.stuck,
      note: 'open deals needing attention',
      warn: summary.stuck > 0,
    },
  ];
}

function outcomeTiles(summary: Summary): StatTile[] {
  const text = (count: number) => `${count} deal${count === 1 ? '' : 's'}`;
  return [
    {
      label: 'Won this month',
      value: formatTileDollars(summary.won.cents),
      note: text(summary.won.count),
    },
    {
      label: 'Lost this month',
      value: formatTileDollars(summary.lost.cents),
      note: text(summary.lost.count),
    },
  ];
}

function topDealsTable(summary: Summary): SafeHtml {
  const rows = summary.topDeals.map(
    (deal) =>
      html`<tr>
        <td><a href="${dealPath(deal.id)}">${deal.name}</a></td>
        <td><a href="${companyPath(deal.company_id)}">${deal.company_name}</a></td>
        <td>${deal.owner_name ?? 'Unassigned'}</td>
        <td>${deal.stage_name}</td>
        <td>${deal.amount_cents === null ? '' : formatWholeDollars(deal.amount_cents)}</td>
        <td>${dateTag(deal.expected_close_on)}</td>
      </tr>`,
  );
  const headers = ['Deal', 'Company', 'Owner', 'Stage', 'Amount', 'Expected close'];
  return table(headers, rows, 'No open deals.', [5], [], { className: 'summary-deals' });
}

function tableauCard(summary: Summary): SafeHtml {
  const { rows, note } = summary.tableau;
  const section = {
    slug: 'tableau',
    title: 'Tableau book totals',
    headers: ['Feed', 'Column', 'Total'],
    note: `Every client you can see, whichever of Team or All is chosen. ${note}`,
    rows,
    numeric: [3],
    empty: 'No Tableau feed keeps a money column for reports.',
  };
  return card('Tableau book totals', sectionTable(section));
}

/** `/reports/summary`: one page for leadership; it prints on a single sheet. */
export function summaryPage(summary: Summary): SafeHtml {
  const subtitle = `${summary.scopeName}, ${summary.quarter.label}.`;
  return layout(
    'Executive summary',
    html`<div class="exec-summary">
      ${pageHeader('Executive summary', subtitle)}${scopeSwitch(summary)}${statTiles(quarterTiles(summary))}
      <div class="summary-charts">
        ${card('Forecast', chartFigure(summary.forecast))}
        ${card('Activity', chartFigure(summary.trend))}
      </div>
      ${card('Top 10 open deals', topDealsTable(summary))}
      ${card('Won and lost this month', statTiles(outcomeTiles(summary)))} ${tableauCard(summary)}
    </div>`,
  );
}
