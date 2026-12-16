import type { Cell } from '../reports/table.ts';
import type { Chart } from './types.ts';

/** "This quarter (Q4 2026)" as "Q4 2026". */
function shortLabel(label: string): string {
  return label.replace(/ \(targets set for .*\)$/, '').replace(/^This \w+ \((.*)\)$/, '$1');
}

/**
 * One stacked column per quarter (closed won, commit, best case, pipeline) with the goal as a line,
 * from the forecast report's By period rows: label, closed, commit, best case, pipeline, weighted, goal.
 */
export function forecastChart(periodRows: Cell[][]): Chart {
  const quarters = periodRows.filter((row) => /Q\d \d{4}/.test(String(row[0])));
  const cents = (row: Cell[], column: number) =>
    (row[column] as { cents: number } | null)?.cents ?? null;
  const column = (name: string, index: number) => ({
    name,
    values: quarters.map((row) => cents(row, index) ?? 0),
  });
  return {
    kind: 'stacked',
    title: 'Forecast by quarter',
    description: `Closed won, commit, best case and pipeline for ${quarters.length} quarters, with the goal.`,
    unit: 'dollars',
    categoryHeading: 'Quarter',
    categories: quarters.map((row) => shortLabel(String(row[0]))),
    series: [
      column('Closed won', 1),
      column('Commit', 2),
      column('Best case', 3),
      column('Pipeline', 4),
    ],
    goal: quarters.map((row) => cents(row, 6)),
  };
}
