import type { Cell } from '../reports/table.ts';
import type { Chart } from './types.ts';

/**
 * Open amount by stage, from the pipeline report's own rows (pipeline, stage, deals, amount, ...),
 * so the bars equal the table. With more than one pipeline each bar names its pipeline.
 */
export function stageChart(rows: Cell[][]): Chart {
  const stages = rows.filter((row) => row[1] !== 'Total');
  const many = new Set(stages.map((row) => row[0])).size > 1;
  const amount = (row: Cell[]) => (row[3] as { cents: number }).cents;
  return {
    kind: 'bars',
    title: 'Open amount by stage',
    description: `Open deal amount in each of ${stages.length} stages, in dollars.`,
    unit: 'dollars',
    categoryHeading: 'Stage',
    categories: stages.map((row) => (many ? `${row[0]}: ${row[1]}` : String(row[1]))),
    series: [{ name: 'Open amount', values: stages.map(amount) }],
  };
}
