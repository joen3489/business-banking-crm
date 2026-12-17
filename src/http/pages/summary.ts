import { formatWholeDollars } from '../../money.ts';
import type { Summary } from '../../reports/summary.ts';
import { sectionTable } from './report-shell.ts';
import { chartFigure } from '../chart-svg.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath, dealPath } from '../paths.ts';
import { percentOf } from './goal-bar.ts';
import { card, pageHeader, statTiles, tileMoney } from './layout-widgets.ts';
import type { StatTile } from './layout-widgets.ts';
import { dateTag } from './when.ts';
import { selectField, table } from './widgets.ts';

export const SUMMARY_PATH = '/reports/summary';

/** The query that reproduces the page's choice; an empty team means every team. */
function choiceQuery(summary: Summary, extra: Record<string, string> = {}): string {
  return new URLSearchParams({
    period: summary.period.key,
    team: summary.teamId,
    ...extra,
  }).toString();
}

/** A deals list link with the filters a tile counts by: the team, and whatever else it names. */
function dealsHref(summary: Summary, filters: Record<string, string>): string {
  const query = new URLSearchParams(filters);
  if (summary.teamId) {
    query.set('team', summary.teamId);
  }
  return `/deals?${query.toString()}`;
}

/** Period and team pickers: a plain GET form, so a chosen view can be bookmarked and shared. */
function pickers(summary: Summary): SafeHtml {
  const periods = summary.periods.map((bucket) => [bucket.key, bucket.label] as const);
  const teams = [['', 'All teams you can see'] as const, ...summary.teams];
  return html`<form class="filters summary-pick" method="get" action="${SUMMARY_PATH}">
    ${selectField('Period', 'period', periods, summary.period.key)}
    ${selectField('Team', 'team', teams, summary.teamId)}
    <div class="filter-actions"><button type="submit">Show</button></div>
  </form>`;
}

function goalTile(summary: Summary): StatTile {
  const { goal } = summary;
  const money = goal === null ? { value: 'None' } : tileMoney(goal);
  const note = [summary.period.label, summary.goalNote].filter(Boolean).join(' ');
  return { label: `Goal for ${summary.goalOwner}`, ...money, note, href: '/goals' };
}

function periodTiles(summary: Summary): StatTile[] {
  const { goal, totals } = summary;
  const key = summary.period.key;
  const open = { status: 'open', period: key };
  return [
    goalTile(summary),
    {
      label: 'Closed',
      ...tileMoney(totals.won),
      note: goal === null ? 'no goal set' : `${percentOf(totals.won, goal)}% of goal`,
      progress: goal === null ? undefined : percentOf(totals.won, goal),
      href: dealsHref(summary, { status: 'won', period: key }),
    },
    {
      label: 'Commit',
      ...tileMoney(totals.commit),
      href: dealsHref(summary, { ...open, forecast: 'commit' }),
    },
    {
      label: 'Pipeline',
      ...tileMoney(totals.pipeline),
      href: dealsHref(summary, { ...open, forecast: 'pipeline' }),
    },
  ];
}

function monthTiles(summary: Summary): StatTile[] {
  const text = (count: number) => `${count} deal${count === 1 ? '' : 's'}`;
  return [
    {
      label: 'Stuck deals',
      value: summary.stuck,
      note: 'open deals needing attention',
      warn: summary.stuck > 0,
      href: dealsHref(summary, { stuck: '1' }),
    },
    {
      label: 'Won this month',
      ...tileMoney(summary.won.cents),
      note: text(summary.won.count),
      href: dealsHref(summary, { status: 'won', period: 'm0' }),
    },
    {
      label: 'Lost this month',
      ...tileMoney(summary.lost.cents),
      note: text(summary.lost.count),
      href: dealsHref(summary, { status: 'lost', period: 'm0' }),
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
  const all = html`<p class="card-link">
    <a href="${dealsHref(summary, { status: 'open' })}">All open deals</a>
  </p>`;
  return html`${table(headers, rows, 'No open deals.', [5], [], { className: 'summary-deals' })}
  ${all}`;
}

function tableauCard(summary: Summary): SafeHtml {
  const { rows, note } = summary.tableau;
  const section = {
    slug: 'tableau',
    title: 'Tableau book totals',
    headers: ['Feed', 'Column', 'Total'],
    note: `Every client you can see, whichever team is chosen. ${note}`,
    rows,
    numeric: [3],
    empty: 'No Tableau feed keeps a money column for reports.',
  };
  return card('Tableau book totals', sectionTable(section));
}

/** Print opens the page in its print layout; the browser's Print prints it on one sheet. */
function printLink(summary: Summary): SafeHtml {
  return html`<a
    class="button small"
    href="${SUMMARY_PATH}?${choiceQuery(summary, { view: 'print' })}"
    >Print</a
  >`;
}

/** On the print layout: how to print, and the way back. Neither is printed. */
function printBar(summary: Summary): SafeHtml {
  return html`<div class="print-bar" role="note">
    <span>Print layout. Print it with your browser: Ctrl+P, or Command+P on a Mac.</span>
    <a href="${SUMMARY_PATH}?${choiceQuery(summary)}">Back to the summary</a>
  </div>`;
}

/** `/reports/summary`: one page for leadership, for a chosen period and team; it prints on a single sheet. */
export function summaryPage(summary: Summary, printView = false): SafeHtml {
  const subtitle = `${summary.scopeName}, ${summary.period.label}.`;
  const head = pageHeader(
    'Executive summary',
    subtitle,
    printView ? undefined : printLink(summary),
  );
  return layout(
    'Executive summary',
    html`<div class="${printView ? 'exec-summary print-view' : 'exec-summary'}">
      ${printView ? printBar(summary) : ''}${head}${printView ? '' : pickers(summary)}
      ${statTiles([...periodTiles(summary), ...monthTiles(summary)])}
      <div class="summary-charts">
        ${card('Forecast', chartFigure(summary.forecast))}
        ${card('Activity', chartFigure(summary.trend))}
      </div>
      ${card('Top 10 open deals', topDealsTable(summary))} ${tableauCard(summary)}
    </div>`,
  );
}
