import { dateText } from '../../domain/time-format.ts';
import { PRODUCTS, labelOf } from '../../domain/vocab.ts';
import { formatWholeDollars } from '../../money.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath, dealPath, taskPath } from '../paths.ts';
import { productTag } from './deal-product.ts';
import { percentText } from './deal-terms.ts';
import { daysInStage, weightedCents } from './deal-data.ts';
import type { DealListRow } from './deal-data.ts';
import { listColumnCells } from './custom-list.ts';
import { pill } from './layout-widgets.ts';
import type { Tone } from './layout-widgets.ts';
import { recordIdentity, subline } from './record-layout.ts';
import type { ListColumn } from './table.ts';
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
  company: (deal) => deal.company_name,
  stage: (deal) => deal.stage_name,
  amount: (deal) => deal.amount_cents,
  owner: (deal) => deal.owner_name,
  close: (deal) => deal.expected_close_on,
  weighted: (deal) => weightedCents(deal),
  next: (deal) => deal.next_task_due ?? deal.next_step_on,
  status: (deal) => deal.status,
  product: (deal) => labelOf(PRODUCTS, deal.product),
  pipeline: (deal) => deal.pipeline_name,
  referral: (deal) => deal.referral_source_name,
};

export const DEAL_DEFAULT_SORT: SortState = { key: 'close', dir: 'asc' };

/** What the cells need besides the row: today's date, and whether a column shows on its own. */
export type DealCellContext = { today: string; shown: readonly string[] };

/** The next task as a link to it, with its date written out; else the deal's next step. */
function nextStepCell(deal: DealListRow): SafeHtml | string {
  if (deal.next_task_title) {
    const text = deal.next_task_due
      ? `${deal.next_task_title} (${dateText(deal.next_task_due)})`
      : deal.next_task_title;
    return deal.next_task_id ? html`<a href="${taskPath(deal.next_task_id)}">${text}</a>` : text;
  }
  if (!deal.next_step) {
    return '';
  }
  return deal.next_step_on ? `${deal.next_step} (${dateText(deal.next_step_on)})` : deal.next_step;
}

/** The last logged activity, as a small second line under the next step. */
function lastActivityLine(deal: DealListRow, context: DealCellContext): SafeHtml | '' {
  if (!deal.last_activity || context.shown.includes('lastActivity')) {
    return '';
  }
  return subline(html`Last activity ${recencyTag(deal.last_activity)}`);
}

function probabilityText(bps: number): string {
  return `${(bps / 100).toFixed(bps % 100 === 0 ? 0 : 1)}%`;
}

/**
 * The deal's company under its name, unless the name already says it. With the Company column
 * shown it is drawn for the phone only, whose two-line row has no Company column.
 */
function companyLine(deal: DealListRow, context: DealCellContext): SafeHtml | '' {
  if (deal.name.toLowerCase().includes(deal.company_name.toLowerCase())) {
    return '';
  }
  const link = html`<a href="${companyPath(deal.company_id)}">${deal.company_name}</a>`;
  return context.shown.includes('company')
    ? html`<div class="sub phone-company">${link}</div>`
    : subline(link);
}

/** The deal's name, its company line and its product unless the Product column is shown. */
function nameCell(deal: DealListRow, context: DealCellContext): SafeHtml {
  const company = companyLine(deal, context);
  const product = context.shown.includes('product')
    ? ''
    : subline(productTag(deal.product, deal.product_family));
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

const plain = (text: string | number | null | undefined) => html`<td>${text ?? ''}</td>`;

const cents = (amount: number | null) => (amount === null ? null : (amount / 100).toFixed(2));

const rateText = (deal: DealListRow) =>
  deal.rate_bps === null ? '' : `${percentText(deal.rate_bps)}%`;
const termText = (deal: DealListRow) => (deal.term_months === null ? '' : `${deal.term_months} mo`);

/** Columns that read only the row: the same for every page. */
const FIXED_COLUMNS: Record<string, ListColumn<DealListRow>> = {
  company: {
    key: 'company',
    heading: 'Company',
    sort: 'company',
    cell: (deal) =>
      html`<td class="c-company">
        <a href="${companyPath(deal.company_id)}">${deal.company_name}</a>
      </td>`,
    csv: (deal) => deal.company_name,
  },
  amount: {
    key: 'amount',
    heading: 'Amount',
    sort: 'amount',
    numeric: true,
    cell: (deal) =>
      html`<td class="c-amount">
        ${deal.amount_cents === null ? '' : formatWholeDollars(deal.amount_cents)}
      </td>`,
    csv: (deal) => cents(deal.amount_cents),
  },
  owner: {
    key: 'owner',
    heading: 'Owner',
    sort: 'owner',
    cell: (deal) => plain(deal.owner_name ?? 'Unassigned'),
    csv: (deal) => deal.owner_name ?? 'Unassigned',
  },
  close: {
    key: 'close',
    heading: 'Expected close',
    sort: 'close',
    cell: (deal) => html`<td class="c-close">${dateTag(deal.expected_close_on)}</td>`,
    csv: (deal) => deal.expected_close_on,
  },
  weighted: {
    key: 'weighted',
    heading: 'Weighted',
    sort: 'weighted',
    numeric: true,
    cell: weightedCell,
    csv: (deal) => cents(weightedCents(deal)),
  },
  status: {
    key: 'status',
    heading: 'Status',
    sort: 'status',
    cell: (deal) => html`<td>${statusPill(deal.status)}</td>`,
    csv: (deal) => deal.status,
  },
};

/** The columns off by default, in their order. */
const MORE_COLUMNS: ListColumn<DealListRow>[] = [
  {
    key: 'product',
    heading: 'Product',
    sort: 'product',
    cell: (deal) => html`<td>${productTag(deal.product, deal.product_family)}</td>`,
    csv: (deal) => labelOf(PRODUCTS, deal.product),
  },
  {
    key: 'pipeline',
    heading: 'Pipeline',
    sort: 'pipeline',
    cell: (deal) => plain(deal.pipeline_name),
    csv: (deal) => deal.pipeline_name,
  },
  {
    key: 'referral',
    heading: 'Referral source',
    sort: 'referral',
    cell: (deal) => plain(deal.referral_source_name),
    csv: (deal) => deal.referral_source_name,
  },
  {
    key: 'lastActivity',
    heading: 'Last activity',
    cell: (deal) => html`<td>${deal.last_activity ? recencyTag(deal.last_activity) : ''}</td>`,
    csv: (deal) => deal.last_activity,
  },
  { key: 'rate', heading: 'Rate', cell: (deal) => plain(rateText(deal)), csv: rateText },
  { key: 'term', heading: 'Term', cell: (deal) => plain(termText(deal)), csv: termText },
  {
    key: 'nextStep',
    heading: 'Next step',
    cell: (deal) => plain(deal.next_step),
    csv: (deal) => deal.next_step,
  },
  {
    key: 'nextStepOn',
    heading: 'Next step on',
    cell: (deal) => plain(dateText(deal.next_step_on)),
    csv: (deal) => deal.next_step_on,
  },
];

/** Every column the deals list can draw, in its order; see LIST_COLUMNS.deals. */
export function dealColumns(context: DealCellContext): ListColumn<DealListRow>[] {
  const fixed = (key: string) => FIXED_COLUMNS[key] as ListColumn<DealListRow>;
  return [
    {
      key: 'name',
      heading: 'Deal',
      sort: 'name',
      cell: (deal) => nameCell(deal, context),
      csv: (deal) => deal.name,
    },
    fixed('company'),
    {
      key: 'stage',
      heading: 'Stage',
      sort: 'stage',
      cell: (deal) => stageCell(deal, context.today),
      csv: (deal) => deal.stage_name,
    },
    ...['amount', 'owner', 'close', 'weighted'].map(fixed),
    {
      key: 'next',
      heading: 'Next task',
      sort: 'next',
      cell: (deal) =>
        html`<td class="c-next">${nextStepCell(deal)}${lastActivityLine(deal, context)}</td>`,
      csv: (deal) => deal.next_task_title,
    },
    fixed('status'),
    ...MORE_COLUMNS,
  ];
}

/** The usual columns as one row, for callers that draw a single deal the way the list does. */
export function dealRowHtml(
  deal: DealListRow,
  pick: SafeHtml | '',
  show: { status: boolean; terms: boolean },
  today: string,
  extra: string[],
): SafeHtml {
  const terms = show.terms ? ['rate', 'term', 'nextStep', 'nextStepOn'] : [];
  const keys = ['name', 'stage', 'amount', 'owner', 'close', 'weighted', 'next'];
  const shown = [...keys, ...(show.status ? ['status'] : []), ...terms];
  const columns = dealColumns({ today, shown }).filter((entry) => shown.includes(entry.key));
  return html`<tr class="deal-row">
    ${pick}${columns.map((entry) => entry.cell(deal))}${listColumnCells(extra)}
  </tr>`;
}

function sum(deals: DealListRow[], amount: (deal: DealListRow) => number | null): number {
  return deals.reduce((total, deal) => total + (amount(deal) ?? 0), 0);
}

/** The count, amount and weighted amount of every deal that matches, not only this page. */
export function dealTotalsRow(
  deals: DealListRow[],
  pick: boolean,
  columns: readonly ListColumn<DealListRow>[],
): SafeHtml {
  const totals: Record<string, SafeHtml> = {
    name: html`<strong>Total (${deals.length})</strong>`,
    amount: html`<strong>${formatWholeDollars(sum(deals, (deal) => deal.amount_cents))}</strong>`,
    weighted: html`<strong>${formatWholeDollars(sum(deals, weightedCents))}</strong>`,
  };
  return html`<tr class="total">
    ${pick ? html`<td class="pick"></td>` : ''}
    ${columns.map((entry) => html`<td>${totals[entry.key] ?? ''}</td>`)}
  </tr>`;
}
