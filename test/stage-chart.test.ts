import assert from 'node:assert/strict';
import { test } from 'node:test';
import { stageChart } from '../src/charts/stage-chart.ts';
import { chartFigure, labelLines } from '../src/http/chart-svg.ts';
import type { Cell } from '../src/reports/table.ts';

function row(pipeline: string, stage: string, deals: number, cents: number): Cell[] {
  return [pipeline, stage, deals, { cents }, { cents }, { bps: 0 }];
}

const ROWS: Cell[][] = [
  row('Commercial lending', 'Underwriting', 2, 500_000_00),
  row('Commercial lending', 'Approved pending final committee review', 1, 200_000_00),
  row('Commercial lending', 'Total', 3, 700_000_00),
  row('Cards and merchant services', 'Lead', 0, 0),
  row('Cards and merchant services', 'Total', 0, 0),
  row('Deposits and treasury', 'Proposal', 1, 850_000_00),
  row('Deposits and treasury', 'Total', 1, 850_000_00),
];

test('the pipeline chart labels bars by stage under each pipeline and hides empty pipelines', () => {
  const chart = stageChart(ROWS);
  assert.deepEqual(chart.categories, [
    'Underwriting',
    'Approved pending final committee review',
    'Proposal',
  ]);
  assert.equal(chart.note, '1 pipeline with no open deals is not drawn.');
  const drawn = chartFigure(chart).toString();
  assert.match(drawn, /class="axis group"[^>]*>Commercial lending</);
  assert.match(drawn, /class="axis group"[^>]*>Deposits and treasury</);
  assert.doesNotMatch(drawn, /Cards and merchant services/);
  assert.match(drawn, /<title>Approved pending final committee review<\/title>/);
  assert.match(drawn, /1 pipeline with no open deals is not drawn\./);
  assert.match(drawn, /Commercial lending: Underwriting/, 'the numbers table names the pipeline');
});

test('a long stage label wraps onto two lines and is never cut before the second line', () => {
  assert.deepEqual(labelLines('Underwriting'), ['Underwriting']);
  assert.deepEqual(labelLines('Approved pending final review'), [
    'Approved pending',
    'final review',
  ]);
  const long = labelLines('Approved pending final committee review and sign-off');
  assert.equal(long.length, 2);
  assert.ok(long.every((line) => line.length <= 20));
});
