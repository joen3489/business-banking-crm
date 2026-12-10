import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { sightOf } from '../../auth/sight.ts';
import { VENDOR_STATUSES, statusLabel } from '../../domain/vendors.ts';
import { VENDOR_CATEGORIES, labelOf } from '../../domain/vocab.ts';
import { listOrders, listVendors } from './vendor-data.ts';
import { orderFiltersFrom, vendorFiltersFrom } from './vendor-list.ts';
import { EMPTY_SCORECARD, daysText, feeText, onTimeText, scorecards } from './vendor-scorecard.ts';

type Cell = string | number | null;

const VENDOR_HEADERS = [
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

/** Every vendor the list filters match (not just the current page), with the scorecard. */
export function vendorsCsvRows(db: DatabaseSync, actor: Actor, url: URL, today: string): Cell[][] {
  const sight = sightOf(db, actor);
  const vendors = listVendors(db, sight, vendorFiltersFrom(url.searchParams), today);
  const cards = scorecards(db, sight, today);
  const rows = vendors.map((vendor) => {
    const card = cards.get(vendor.id) ?? EMPTY_SCORECARD;
    const categories = (vendor.categories ?? '').split(',').filter(Boolean).sort();
    return [
      vendor.company_name,
      categories.map((key) => labelOf(VENDOR_CATEGORIES, key)).join('; '),
      statusLabel(VENDOR_STATUSES, vendor.status),
      vendor.review_on,
      card.engagements,
      onTimeText(card),
      daysText(card.averageDays),
      daysText(card.medianDays),
      feeText(card.averageFeeCents),
      card.cancelled,
      vendor.overdue,
    ];
  });
  return [VENDOR_HEADERS, ...rows];
}

const ORDER_HEADERS = [
  'Deal',
  'Banker',
  'Vendor',
  'Category',
  'Contact',
  'Ordered',
  'Received',
  'Status',
  'Fee (cents)',
];

/** Every engagement the orders filters match, with the contact and the fee in cents. */
export function ordersCsvRows(db: DatabaseSync, actor: Actor, url: URL, today: string): Cell[][] {
  const orders = listOrders(db, sightOf(db, actor), orderFiltersFrom(url, actor), today);
  const rows = orders.map((order) => [
    order.deal_name,
    order.owner_name,
    order.vendor_name,
    labelOf(VENDOR_CATEGORIES, order.category),
    order.contact_name,
    order.ordered_on,
    order.received_on,
    order.status,
    order.fee_cents,
  ]);
  return [ORDER_HEADERS, ...rows];
}
