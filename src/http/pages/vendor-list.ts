import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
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
import type { Engagement, VendorFilters, VendorListRow } from './vendor-data.ts';
import { averageDays, categoryNames, vendorStatusPill } from './vendor-widgets.ts';

const STATUS_OPTIONS: Option[] = VENDOR_STATUSES.map(([key, label]) => [key, label] as const);

function filtersFrom(params: URLSearchParams): VendorFilters {
  const status = params.get('status') ?? '';
  return {
    category: params.get('category') ?? '',
    status: STATUS_OPTIONS.some(([key]) => key === status) ? status : '',
    reviewDue: params.has('review'),
  };
}

function vendorRow(vendor: VendorListRow, today: string): SafeHtml {
  const due = vendor.review_on !== null && vendor.review_on <= today;
  const review = vendor.review_on ? longDate(vendor.review_on) : '';
  return html`<tr>
    <td>${recordIdentity(companyPath(vendor.company_id), vendor.company_name)}</td>
    <td>${categoryNames(vendor.categories)}</td>
    <td>${vendorStatusPill(vendor.status)}</td>
    <td>${review} ${due ? pill('Review due', 'warn') : ''}</td>
    <td>${vendor.engagements}</td>
    <td>${vendor.received}</td>
    <td>${averageDays(vendor.average_days)}</td>
    <td>${vendor.overdue ? pill(`${vendor.overdue} overdue`, 'bad') : ''}</td>
  </tr>`;
}

const HEADERS = [
  'Vendor',
  'Categories',
  'Status',
  'Review date',
  'Engagements',
  'Received',
  'Average turnaround',
  'Overdue',
];

export function vendorsPage(db: DatabaseSync, url: URL, today: string): SafeHtml {
  const filters = filtersFrom(url.searchParams);
  const slice = pageOf(listVendors(db, filters, today), url.searchParams);
  const form = html`<form class="filters" method="get" action="/vendors">
    ${selectField('Category', 'category', vocabOptions(VENDOR_CATEGORIES), filters.category, 'All')}
    ${selectField('Status', 'status', STATUS_OPTIONS, filters.status, 'All')}
    ${checkboxField('Review due', 'review', filters.reviewDue)} ${filterActions()}
  </form>`;
  const rows = slice.rows.map((vendor) => vendorRow(vendor, today));
  const note = 'No vendors match. A manager marks a company as a vendor from its page.';
  return layout(
    'Vendors',
    html`${pageHeader('Vendors', undefined, [
      html`<a class="button small" href="/vendors/orders">Vendor orders</a>`,
    ])}
    ${listCard(html`${table(HEADERS, rows, note, [5, 6])}${pager(slice, url.searchParams)}`, form)}`,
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

/** Engagements across deals. `overdue=1` keeps unreceived orders past the cutoff; `owner=mine` the actor's deals. */
export function ordersPage(db: DatabaseSync, actor: Actor, url: URL, today: string): SafeHtml {
  const overdue = url.searchParams.get('overdue') === '1';
  const mine = url.searchParams.get('owner') === 'mine';
  const orders = listOrders(db, { overdue, ownerId: mine ? actor.id : null }, today);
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
    html`${pageHeader('Vendor orders', overdue ? 'Ordered over 21 days ago, not yet received' : '')}
    ${listCard(html`${table(ORDER_HEADERS, rows, 'No vendor orders.', [8])}${pager(slice, url.searchParams)}`, form)}`,
  );
}
