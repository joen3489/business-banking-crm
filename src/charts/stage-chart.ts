import type { Cell } from '../reports/table.ts';
import type { Chart } from './types.ts';

/**
 * Open amount by stage, from the pipeline report's own rows (pipeline, stage, deals, amount, ...),
 * so the bars equal the table. Bars are labelled by stage under a heading for each pipeline, and a
 * pipeline with no open deals is left out, with a line saying how many were.
 */
export function stageChart(rows: Cell[][]): Chart {
  const empty = new Set(
    rows.filter((row) => row[1] === 'Total' && row[2] === 0).map((row) => row[0]),
  );
  const stages = rows.filter((row) => row[1] !== 'Total' && !empty.has(row[0]));
  const amount = (row: Cell[]) => (row[3] as { cents: number }).cents;
  const hidden = empty.size;
  const note =
    hidden === 0
      ? undefined
      : `${hidden} pipeline${hidden === 1 ? '' : 's'} with no open deals ${hidden === 1 ? 'is' : 'are'} not drawn.`;
  return {
    kind: 'bars',
    title: 'Open amount by stage',
    description: `Open deal amount in each of ${stages.length} stages, in dollars.`,
    unit: 'dollars',
    categoryHeading: 'Stage',
    categories: stages.map((row) => String(row[1])),
    groups: stages.map((row) => String(row[0])),
    ...(note ? { note } : {}),
    series: [{ name: 'Open amount', values: stages.map(amount) }],
  };
}
