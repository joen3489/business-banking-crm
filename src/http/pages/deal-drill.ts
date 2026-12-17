import type { DatabaseSync } from 'node:sqlite';
import { FORECAST_CATEGORIES, forecastBuckets } from '../../domain/forecast.ts';
import type { Bucket } from '../../domain/forecast.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import type { Sight } from '../../auth/sight.ts';
import { teamOptions, teamUnitIds } from '../../reports/team.ts';
import type { DealListRow } from './deal-data.ts';
import { classifyDeal } from './today-deals.ts';
import { checkboxField, selectField } from './widgets.ts';
import type { Option } from './widgets.ts';

/**
 * The deals list filters the Executive summary's tiles link with, so a tile opens exactly the deals
 * it counts: a team and its subtree, a forecast period (open deals by expected close, won and lost
 * ones by close date), a forecast category, and the deals Today lists as stuck.
 */
export type DrillFilters = { team: string; period: string; forecast: string; stuck: boolean };

/** The columns the drill filters read, beyond a list row's own. */
export type DrillRow = DealListRow & {
  unit_id: string;
  closed_on: string | null;
  forecast_category: string;
  pipeline_kind: string;
};

const FORECAST_LABELS: Record<string, string> = {
  pipeline: 'Pipeline',
  best_case: 'Best case',
  commit: 'Commit',
  omitted: 'Omitted',
};

export function drillFrom(params: URLSearchParams): DrillFilters {
  const forecast = params.get('forecast') ?? '';
  return {
    team: params.get('team') ?? '',
    period: params.get('period') ?? '',
    forecast: (FORECAST_CATEGORIES as readonly string[]).includes(forecast) ? forecast : '',
    stuck: ['on', '1'].includes(params.get('stuck') ?? ''),
  };
}

export function periodOf(key: string, today: string): Bucket | undefined {
  return forecastBuckets(today).find((bucket) => bucket.key === key);
}

/** The date a deal counts on in a period: its close date once closed, else its expected close. */
function countedOn(deal: DrillRow): string | null {
  return deal.status === 'open' ? deal.expected_close_on : deal.closed_on;
}

function inPeriod(deal: DrillRow, period: Bucket | undefined): boolean {
  const on = countedOn(deal);
  return !period || (on !== null && on >= period.start && on < period.end);
}

/** A forecast category counts only deals of product pipelines, as the forecast does. */
function inForecast(deal: DrillRow, forecast: string): boolean {
  return !forecast || (deal.pipeline_kind === 'product' && deal.forecast_category === forecast);
}

/** Keeps the deals the drill filters allow; every row is already one the viewer sees. */
export function applyDrill(
  db: DatabaseSync,
  deals: DrillRow[],
  drill: DrillFilters,
  today: string,
): DrillRow[] {
  const units = drill.team ? new Set(teamUnitIds(db, drill.team)) : null;
  const period = drill.period ? periodOf(drill.period, today) : undefined;
  return deals.filter(
    (deal) =>
      (!units || units.has(deal.unit_id)) &&
      inPeriod(deal, period) &&
      inForecast(deal, drill.forecast) &&
      (!drill.stuck || (deal.status === 'open' && classifyDeal(deal, today).group === 'stuck')),
  );
}

/** Team, period, forecast category and Stuck on the deals list's filter form. */
export function drillFields(
  db: DatabaseSync,
  sight: Sight,
  drill: DrillFilters,
  today: string,
): SafeHtml {
  const periods: Option[] = forecastBuckets(today).map((bucket) => [bucket.key, bucket.label]);
  const categories: Option[] = FORECAST_CATEGORIES.map((key) => [key, FORECAST_LABELS[key] ?? key]);
  return html`${selectField('Team', 'team', teamOptions(db, sight), drill.team, 'All teams')}
  ${selectField('Closing or closed in', 'period', periods, drill.period, 'Any time')}
  ${selectField('Forecast category', 'forecast', categories, drill.forecast, 'Any')}
  ${checkboxField('Stuck', 'stuck', drill.stuck)}`;
}
