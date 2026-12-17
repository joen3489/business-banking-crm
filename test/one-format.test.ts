import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dealRowHtml } from '../src/http/pages/deal-list-table.ts';
import type { DealListRow } from '../src/http/pages/deal-data.ts';
import { customChangeReader } from '../src/http/pages/custom-changes.ts';
import { statTiles, tileMoney } from '../src/http/pages/layout-widgets.ts';
import { diffLines } from '../src/http/pages/record-changes.ts';
import { loanMoney, money } from '../src/http/pages/record-layout.ts';
import { sectionTable } from '../src/http/pages/report-shell.ts';
import { factText } from '../src/tableau/fact-text.ts';
import { freshDatabase } from './helpers.ts';

test('money: whole dollars on records, cents on loans, short tiles with the exact figure in a tip', () => {
  assert.equal(money(62_000_000), '$620,000');
  assert.equal(loanMoney(153_000_050), '$1,530,000.50');
  const tile = statTiles([{ label: 'Amount', ...tileMoney(1_763_260_000) }]).value;
  assert.match(tile, /<div class="value">\$17\.6M<\/div>/);
  assert.match(tile, /Exactly \$17,632,600\./);
  assert.deepEqual(tileMoney(90_000), { value: '$900' }, 'no tip when the short figure is exact');
});

test('Tableau facts read as written dates and whole dollars; a loan feed keeps its cents', () => {
  assert.equal(factText('2026-10-30'), 'Oct 30, 2026');
  assert.equal(factText('$592,500.00'), '$592,500');
  assert.equal(factText('-$1,250.40'), '-$1,250');
  assert.equal(factText('$595,000.10', true), '$595,000.10');
  assert.equal(factText('Gold'), 'Gold');
});

test('change and audit values read as written dates; text that only looks like a date stays text', () => {
  const row = {
    at: '2026-12-16T20:59:25.233Z',
    actor_id: 'u',
    actor_name: 'Pat',
    command: 'task.complete',
    before_json: JSON.stringify({ closed_on: null, name: 'Term 2', current_balance_cents: null }),
    after_json: JSON.stringify({
      closed_on: '2026-08-18',
      name: 'Term 3',
      current_balance_cents: 153_000_000,
      completed_at: '2026-12-16T20:59:25.233Z',
    }),
  };
  const lines = diffLines(new Map(), customChangeReader(freshDatabase()), row).join('\n');
  assert.match(lines, /none → Aug 18, 2026/);
  assert.match(lines, /Term 2 → Term 3/);
  assert.match(lines, /\$1,530,000\.00/);
  assert.match(lines, /Dec 16, (2026, )?\d+:59 PM/);
  assert.doesNotMatch(lines, /\d{4}-\d{2}-\d{2}/);
});

test('report cells and the deals list next step show written dates, never ISO', () => {
  const section = {
    slug: 's',
    title: 'S',
    headers: ['Week', 'Amount'],
    rows: [['2026-10-26', { cents: 12_345_600 }]],
    numeric: [2],
    empty: '',
  };
  const out = sectionTable(section).value;
  assert.match(out, /Oct 26, 2026/);
  assert.match(out, /\$123,456</);
  const deal = {
    id: 'd',
    name: 'Cobalt Ridge Equipment loan',
    company_id: 'c',
    company_name: 'Cobalt Ridge',
    pipeline_name: 'Commercial lending',
    stage_name: 'Lead',
    product: 'term_loan',
    product_family: null,
    status: 'open',
    amount_cents: 160_000_000,
    owner_id: null,
    owner_name: null,
    expected_close_on: '2027-01-15',
    probability_bps: 1000,
    stage_entered_at: '2026-12-01T00:00:00.000Z',
    created_at: '2026-12-01T00:00:00.000Z',
    last_activity: null,
    next_task_title: 'Order the appraisal',
    next_task_due: '2026-12-18',
    rate_bps: null,
    term_months: null,
    amortization_months: null,
    purpose: null,
    collateral: null,
    property_address: null,
    next_step: null,
    next_step_on: null,
  } as unknown as DealListRow;
  const row = dealRowHtml(deal, '', { status: false, terms: false }, '2026-12-16', []).value;
  assert.match(row, /Order the appraisal \(Dec 18, 2026\)/);
  assert.match(row, /\$1,600,000\s*</);
  assert.doesNotMatch(row, /\$1,600,000\.00|2026-12-18\)/);
});
