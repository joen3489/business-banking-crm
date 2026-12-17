import { dateText } from '../../domain/time-format.ts';
import { formatWholeDollars } from '../../money.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath, dealPath } from '../paths.ts';
import { productTag } from './deal-product.ts';
import { percentText } from './deal-terms.ts';
import { daysInStage, weightedCents } from './deal-data.ts';
import type { DealListRow } from './deal-data.ts';
import { listColumnCells } from './custom-list.ts';
import { pill } from './layout-widgets.ts';
import type { Tone } from './layout-widgets.ts';
import { recordIdentity, subline } from './record-layout.ts';
import { dateTag, recencyTag } from './when.ts';
import type { SortColumns, SortState } from './sorting.ts';

const STATUS_TONES: Record<string, Tone> = { open: 'info', won: 'good', lost: 'bad' };

export function statusPill(status: string): SafeHtml {
  const label = status.charAt(0).toUpperCase() + status.slice(1);
  return pill(label, STATUS_TONES[status] ?? 'neutral');
}

/** The sort keys of the deals list, with how each reads a row. Nothing here reaches SQL. */
export const DEAL_SORT: SortColumns<DealListRow> = {
  name: (deal) => deal.name,
  stage: (deal) => deal.stage_name,
  amount: (deal) => deal.amount_cents,
  owner: (deal) => deal.owner_name,
  close: (deal) => deal.expected_close_on,
  weighted: (deal) => weightedCents(deal),
  next: (deal) => deal.next_task_due ?? deal.next_step_on,
  status: (deal) => deal.status,
};

export const DEAL_DEFAULT_SORT: SortState = { key: 'close', dir: 'asc' };

export type DealColumns = {
  /** Status is a column only while the list is not already filtered to one status. */
  status: boolean;
  terms: boolean;
};

const TERM_HEADERS = ['Rate', 'Term', 'Next step', 'Next step on'];

/** The column headings with the sort key of each, in order (custom columns follow and do not sort). */
export function dealHeaders(show: DealColumns): Array<[heading: string, key?: string]> {
  return [
    ['Deal', 'name'],
    ['Stage', 'stage'],
    ['Amount', 'amount'],
    ['Owner', 'owner'],
    ['Expected close', 'close'],
    ['Weighted', 'weighted'],
    ['Next task', 'next'],
    ...(show.status ? [['Status', 'status'] as [string, string]] : []),
    ...(show.terms ? TERM_HEADERS.map((heading): [string] => [heading]) : []),
  ];
}

/** Right-aligned columns: amount and weighted. */
export const DEAL_NUMBER_COLUMNS = [3, 6];

function nextStepText(deal: DealListRow): string {
  if (deal.next_task_title) {
    return deal.next_task_due
      ? `${deal.next_task_title} (${dateText(deal.next_task_due)})`
      : deal.next_task_title;
  }
  if (!deal.next_step) {
    return '';
  }
  return deal.next_step_on ? `${deal.next_step} (${dateText(deal.next_step_on)})` : deal.next_step;
}

/** The last logged activity, as a small second line under the next step. */
function lastActivityLine(deal: DealListRow): SafeHtml | '' {
  return deal.last_activity ? subline(html`Last activity ${recencyTag(deal.last_activity)}`) : '';
}

function probabilityText(bps: number): string {
  return `${(bps / 100).toFixed(bps % 100 === 0 ? 0 : 1)}%`;
}

/** The deal's name, with its company underneath only when the name does not already say it. */
function nameCell(deal: DealListRow): SafeHtml {
  const named = deal.name.toLowerCase().includes(deal.company_name.toLowerCase());
  const company = named
    ? ''
    : subline(html`<a href="${companyPath(deal.company_id)}">${deal.company_name}</a>`);
  const product = subline(productTag(deal.product, deal.product_family));
  return html`<td class="c-name">
    ${recordIdentity(dealPath(deal.id), deal.name)}${company}${product}
  </td>`;
}

function stageCell(deal: DealListRow, today: string): SafeHtml {
  const days = daysInStage(deal, today);
  const age = days === 1 ? '1 day in stage' : `${days} days in stage`;
  const sub = deal.status === 'open' ? subline(age) : '';
  return html`<td class="c-stage" title="${deal.pipeline_name}">${deal.stage_name}${sub}</td>`;
}

function weightedCell(deal: DealListRow): SafeHtml {
  const weighted = weightedCents(deal);
  const text = weighted === null ? '' : formatWholeDollars(weighted);
  return html`<td>${text}${subline(probabilityText(deal.probability_bps))}</td>`;
}

export function dealRowHtml(
  deal: DealListRow,
  pick: SafeHtml | '',
  show: DealColumns,
  today: string,
  extra: string[],
): SafeHtml {
  const rate = deal.rate_bps === null ? '' : `${percentText(deal.rate_bps)}%`;
  const term = deal.term_months === null ? '' : `${deal.term_months} mo`;
  return html`<tr class="deal-row">
    ${pick}${nameCell(deal)}${stageCell(deal, today)}
    <td class="c-amount">
      ${deal.amount_cents === null ? '' : formatWholeDollars(deal.amount_cents)}
    </td>
    <td>${deal.owner_name ?? 'Unassigned'}</td>
    <td class="c-close">${dateTag(deal.expected_close_on)}</td>
    ${weightedCell(deal)}
    <td class="c-next">${nextStepText(deal)}${lastActivityLine(deal)}</td>
    ${show.status ? html`<td>${statusPill(deal.status)}</td>` : ''}
    ${show.terms ? listColumnCells([rate, term, deal.next_step ?? '', dateText(deal.next_step_on)]) : ''}
    ${listColumnCells(extra)}
  </tr>`;
}

function sum(deals: DealListRow[], amount: (deal: DealListRow) => number | null): number {
  return deals.reduce((total, deal) => total + (amount(deal) ?? 0), 0);
}

/** The count, amount and weighted amount of every deal that matches, not only this page. */
export function dealTotalsRow(
  deals: DealListRow[],
  pick: boolean,
  show: DealColumns,
  customColumns: number,
): SafeHtml {
  const cells = (count: number) => Array.from({ length: count }, () => html`<td></td>`);
  const trailing = 2 + (show.status ? 1 : 0) + (show.terms ? TERM_HEADERS.length : 0);
  return html`<tr class="total">
    ${pick ? html`<td class="pick"></td>` : ''}
    <td><strong>Total (${deals.length})</strong></td>
    <td></td>
    <td><strong>${formatWholeDollars(sum(deals, (deal) => deal.amount_cents))}</strong></td>
    <td></td>
    <td></td>
    <td><strong>${formatWholeDollars(sum(deals, weightedCents))}</strong></td>
    ${cells(trailing - 1 + customColumns)}
  </tr>`;
}
