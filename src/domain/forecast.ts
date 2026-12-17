import { addMonths } from '../dates.ts';
import { addDays } from './key-dates.ts';

export const FORECAST_CATEGORIES = ['pipeline', 'best_case', 'commit', 'omitted'] as const;
export type ForecastCategory = (typeof FORECAST_CATEGORIES)[number];

export const FORECAST_LABELS: Record<ForecastCategory, string> = {
  pipeline: 'Pipeline',
  best_case: 'Best case',
  commit: 'Commit',
  omitted: 'Omitted',
};

export function forecastLabel(category: string): string {
  return FORECAST_LABELS[category as ForecastCategory] ?? category;
}

export const GOAL_METRICS = [
  'booked_amount',
  'deals_won',
  'calls',
  'meetings',
  'new_pipeline_amount',
  'referrals_sent',
] as const;
export type GoalMetric = (typeof GOAL_METRICS)[number];

export const METRIC_LABELS: Record<GoalMetric, string> = {
  booked_amount: 'Booked amount',
  deals_won: 'Deals won',
  calls: 'Calls',
  meetings: 'Meetings',
  new_pipeline_amount: 'New pipeline amount',
  referrals_sent: 'Referrals sent',
};

/** Metrics counted in cents; the others are counts. */
export function isMoneyMetric(metric: string): boolean {
  return metric === 'booked_amount' || metric === 'new_pipeline_amount';
}

/** Metrics that can be narrowed to one product: only deals carry a product. */
export function allowsProduct(metric: string): boolean {
  return metric !== 'calls' && metric !== 'meetings';
}

export type PeriodKind = 'month' | 'quarter';

/** First day of the month or quarter holding `date`. */
export function periodStartOf(kind: PeriodKind, date: string): string {
  const month = Number(date.slice(5, 7));
  const first = kind === 'month' ? month : Math.floor((month - 1) / 3) * 3 + 1;
  return `${date.slice(0, 4)}-${String(first).padStart(2, '0')}-01`;
}

/** The day after the period's last day. */
export function periodEndOf(kind: PeriodKind, start: string): string {
  return addMonths(start, kind === 'month' ? 1 : 3);
}

/** The Monday on or before `date`. */
export function mondayOf(date: string): string {
  const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
  return addDays(date, -((weekday + 6) % 7));
}

export type Bucket = {
  key: string;
  label: string;
  kind: PeriodKind | 'year';
  /** First day, and the exclusive end. */
  start: string;
  end: string;
};

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

function monthBucket(today: string, offset: number): Bucket {
  const start = addMonths(periodStartOf('month', today), offset);
  const name = `${MONTH_NAMES[Number(start.slice(5, 7)) - 1]} ${start.slice(0, 4)}`;
  const label = offset === 0 ? `This month (${name})` : name;
  return { key: `m${offset}`, label, kind: 'month', start, end: periodEndOf('month', start) };
}

function quarterBucket(today: string, offset: number): Bucket {
  const start = addMonths(periodStartOf('quarter', today), offset * 3);
  const number = Math.floor((Number(start.slice(5, 7)) - 1) / 3) + 1;
  const name = `Q${number} ${start.slice(0, 4)}`;
  const label = offset === 0 ? `This quarter (${name})` : name;
  return { key: `q${offset}`, label, kind: 'quarter', start, end: periodEndOf('quarter', start) };
}

/** This month and three more, this quarter and three more, and this calendar year. */
export function forecastBuckets(today: string): Bucket[] {
  const year = today.slice(0, 4);
  const thisYear: Bucket = {
    key: 'year',
    label: `This year (${year})`,
    kind: 'year',
    start: `${year}-01-01`,
    end: `${Number(year) + 1}-01-01`,
  };
  const offsets = [0, 1, 2, 3];
  return [
    ...offsets.map((offset) => monthBucket(today, offset)),
    ...offsets.map((offset) => quarterBucket(today, offset)),
    thisYear,
  ];
}
