import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { sightOf } from '../../auth/sight.ts';
import { VENDOR_STATUSES } from '../../domain/vendors.ts';
import { VENDOR_CATEGORIES, labelOf } from '../../domain/vocab.ts';
import { formatCents } from '../../money.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath, dealPath } from '../paths.ts';
import { listCard, pageHeader, pill } from './layout-widgets.ts';
import { pageOf, pager } from './paging.ts';
import { longDate, recordIdentity } from './record-layout.ts';
import { checkboxField, filterActions, selectField, table, vocabOptions } from './widgets.ts';
import type { Option } from './widgets.ts';
import { listOrders, listVendors } from './vendor-data.ts';
import type { Engagement, OrderFilters, VendorFilters, VendorListRow } from './vendor-data.ts';
import { EMPTY_SCORECARD, daysText, feeText, onTimeText, scorecards } from './vendor-scorecard.ts';
import type { Scorecard } from './vendor-scorecard.ts';
import { categoryNames, vendorStatusPill } from './vendor-widgets.ts';

const STATUS_OPTIONS: Option[] = VENDOR_STATUSES.map(([key, label]) => [key, label] as const);

export function vendorFiltersFrom(params: URLSearchParams): VendorFilters {
  const status = params.get('status') ?? '';
  return {
    category: params.get('category') ?? '',
    status: STATUS_OPTIONS.some(([key]) => key === status) ? status : '',
    reviewDue: params.has('review'),
  };
}

/** The same path with the page's filters, minus paging, for the CSV link. */
function csvHref(path: string, url: URL): string {
  const params = new URLSearchParams(url.searchParams);
  params.delete('page');
  const query = params.toString();
  return query ? `${path}?${query}` : path;
}

function vendorRow(vendor: VendorListRow, card: Scorecard, today: string): SafeHtml {
  const due = vendor.review_on !== null && vendor.review_on <= today;
  const review = vendor.review_on ? longDate(vendor.review_on) : '';
  return html`<tr>
    <td>${recordIdentity(companyPath(vendor.company_id), vendor.company_name)}</td>
    <td>${categoryNames(vendor.categories)}</td>
    <td>${vendorStatusPill(vendor.status)}</td>
    <td>${review} ${due ? pill('Review due', 'warn') : ''}</td>
    <td>${card.engagements}</td>
    <td>${onTimeText(card)}</td>
    <td>${daysText(card.averageDays)}</td>
    <td>${daysText(card.medianDays)}</td>
    <td>${feeText(card.averageFeeCents)}</td>
    <td>${card.cancelled}</td>
    <td>${vendor.overdue ? pill(`${vendor.overdue} overdue`, 'bad') : ''}</td>
  </tr>`;
}

const HEADERS = [
  'Vendor',
  'Categories',
  'Status',
  'Review date',
  'Engagements, 12 months',
  'Received on time',
  'Average turnaround',
  'Median turnaround',
  'Average fee',
  'Cancelled',
  'Overdue',
];

export function vendorsPage(db: DatabaseSync, actor: Actor, url: URL, today: string): SafeHtml {
  const sight = sightOf(db, actor);
  const filters = vendorFiltersFrom(url.searchParams);
  const slice = pageOf(listVendors(db, sight, filters, today), url.searchParams);
  const form = html`<form class="filters" method="get" action="/vendors">
    ${selectField('Category', 'category', vocabOptions(VENDOR_CATEGORIES), filters.category, 'All')}
    ${selectField('Status', 'status', STATUS_OPTIONS, filters.status, 'All')}
    ${checkboxField('Review due', 'review', filters.reviewDue)} ${filterActions()}
  </form>`;
  const cards = scorecards(db, sight, today);
  const rows = slice.rows.map((vendor) =>
    vendorRow(vendor, cards.get(vendor.id) ?? EMPTY_SCORECARD, today),
  );
  const note = 'No vendors match. A manager marks a company as a vendor from its page.';
  return layout(
    'Vendors',
    html`${pageHeader('Vendors', undefined, [
      html`<a class="button small" href="/vendors/orders">Vendor orders</a>`,
      html`<a class="button small" href="${csvHref('/vendors.csv', url)}">Download CSV</a>`,
    ])}
    ${listCard(html`${table(HEADERS, rows, note, [5, 9, 10])}${pager(slice, url.searchParams)}`, form)}`,
  );
}

function orderRow(order: Engagement, today: string): SafeHtml {
  const days = Math.round((Date.parse(today) - Date.parse(order.ordered_on)) / 86_400_000);
  const waiting = order.status === 'ordered' ? `${days} days` : '';
  return html`<tr>
    <td><a href="${dealPath(order.deal_id)}">${order.deal_name}</a></td>
    <td>${order.owner_name ?? 'Unassigned'}</td>
    <td><a href="${companyPath(order.vendor_company_id)}">${order.vendor_name}</a></td>
    <td>${labelOf(VENDOR_CATEGORIES, order.category)}</td>
    <td>${longDate(order.ordered_on)}</td>
    <td>${order.received_on ? longDate(order.received_on) : waiting}</td>
    <td>${order.status}</td>
    <td>${order.fee_cents === null ? '' : formatCents(order.fee_cents)}</td>
  </tr>`;
}

const ORDER_HEADERS = [
  'Deal',
  'Banker',
  'Vendor',
  'Category',
  'Ordered',
  'Received / waiting',
  'Status',
  'Fee',
];

export function orderFiltersFrom(url: URL, actor: Actor): OrderFilters {
  const mine = url.searchParams.get('owner') === 'mine';
  return { overdue: url.searchParams.get('overdue') === '1', ownerId: mine ? actor.id : null };
}

/** Engagements across deals. `overdue=1` keeps unreceived orders past the cutoff; `owner=mine` the actor's deals. */
export function ordersPage(db: DatabaseSync, actor: Actor, url: URL, today: string): SafeHtml {
  const overdue = url.searchParams.get('overdue') === '1';
  const mine = url.searchParams.get('owner') === 'mine';
  const orders = listOrders(db, sightOf(db, actor), orderFiltersFrom(url, actor), today);
  const slice = pageOf(orders, url.searchParams);
  const form = html`<form class="filters" method="get" action="/vendors/orders">
    <label
      ><input type="checkbox" name="overdue" value="1" ${overdue ? 'checked' : ''} /> Overdue
      only</label
    >
    <label
      ><input type="checkbox" name="owner" value="mine" ${mine ? 'checked' : ''} /> My deals
      only</label
    >
    ${filterActions()}
  </form>`;
  const rows = slice.rows.map((order) => orderRow(order, today));
  return layout(
    'Vendor orders',
    html`${pageHeader(
      'Vendor orders',
      overdue ? 'Ordered over 21 days ago, not yet received' : '',
      [
        html`<a class="button small" href="${csvHref('/vendors/orders.csv', url)}"
          >Download CSV</a
        >`,
      ],
    )}
    ${listCard(html`${table(ORDER_HEADERS, rows, 'No vendor orders.', [8])}${pager(slice, url.searchParams)}`, form)}`,
  );
}
