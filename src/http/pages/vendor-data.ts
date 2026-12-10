import type { DatabaseSync } from 'node:sqlite';
import { visibleSql } from '../../auth/scope.ts';
import type { Sight } from '../../auth/sight.ts';
import { overdueCutoff } from '../../domain/vendors.ts';

export type VendorListRow = {
  id: string;
  company_id: string;
  company_name: string;
  status: string;
  review_on: string | null;
  categories: string | null;
  overdue: number;
};

export type VendorFilters = { category: string; status: string; reviewDue: boolean };

export function listVendors(
  db: DatabaseSync,
  sight: Sight,
  filters: VendorFilters,
  today: string,
): VendorListRow[] {
  return db
    .prepare(
      `SELECT v.id, v.company_id, c.legal_name AS company_name, v.status, v.review_on,
              (SELECT group_concat(category) FROM vendor_categories WHERE vendor_id = v.id)
                AS categories,
              (SELECT count(*) FROM deal_vendors dv
               WHERE dv.vendor_id = v.id AND dv.status = 'ordered' AND dv.ordered_on < ?1
                 AND ${visibleSql(sight, 'deal_vendors', 'dv')}) AS overdue
       FROM vendors v JOIN companies c ON c.id = v.company_id
       WHERE (?2 = '' OR v.status = ?2)
         AND (?3 = '' OR EXISTS (SELECT 1 FROM vendor_categories k
                                 WHERE k.vendor_id = v.id AND k.category = ?3))
         AND (?4 = 0 OR (v.review_on IS NOT NULL AND v.review_on <= ?5))
       ORDER BY c.legal_name COLLATE NOCASE, v.id`,
    )
    .all(
      overdueCutoff(today),
      filters.status,
      filters.category,
      filters.reviewDue ? 1 : 0,
      today,
    ) as VendorListRow[];
}

export type Engagement = {
  id: string;
  version: number;
  deal_id: string;
  deal_name: string;
  vendor_id: string;
  vendor_company_id: string;
  vendor_name: string;
  vendor_status: string;
  category: string;
  contact_id: string | null;
  contact_name: string | null;
  ordered_on: string;
  received_on: string | null;
  fee_cents: number | null;
  status: string;
  owner_name: string | null;
};

const ENGAGEMENT_SELECT = `SELECT e.id, e.version, e.deal_id, d.name AS deal_name, e.vendor_id,
    v.company_id AS vendor_company_id, c.legal_name AS vendor_name, v.status AS vendor_status,
    e.category, e.contact_id, k.display_name AS contact_name, e.ordered_on, e.received_on,
    e.fee_cents, e.status, u.display_name AS owner_name
  FROM deal_vendors e
  JOIN deals d ON d.id = e.deal_id
  JOIN vendors v ON v.id = e.vendor_id
  JOIN companies c ON c.id = v.company_id
  LEFT JOIN contacts k ON k.id = e.contact_id
  LEFT JOIN users u ON u.id = d.owner_id`;

export function engagementsOfDeal(db: DatabaseSync, sight: Sight, dealId: string): Engagement[] {
  return db
    .prepare(
      `${ENGAGEMENT_SELECT} WHERE e.deal_id = ? AND ${visibleSql(sight, 'deal_vendors', 'e')}
       ORDER BY e.ordered_on DESC, e.id`,
    )
    .all(dealId) as Engagement[];
}

export function engagementsOfVendor(
  db: DatabaseSync,
  sight: Sight,
  vendorId: string,
): Engagement[] {
  return db
    .prepare(
      `${ENGAGEMENT_SELECT} WHERE e.vendor_id = ? AND ${visibleSql(sight, 'deal_vendors', 'e')}
       ORDER BY e.ordered_on DESC, e.id`,
    )
    .all(vendorId) as Engagement[];
}

export type OrderFilters = { overdue: boolean; ownerId: string | null };

/** Engagements across deals; unreceived ones first. Overdue means ordered before the cutoff. */
export function listOrders(
  db: DatabaseSync,
  sight: Sight,
  filters: OrderFilters,
  today: string,
): Engagement[] {
  return db
    .prepare(
      `${ENGAGEMENT_SELECT}
       WHERE (?1 = 0 OR (e.status = 'ordered' AND e.ordered_on < ?2))
         AND (?3 IS NULL OR d.owner_id = ?3)
         AND ${visibleSql(sight, 'deal_vendors', 'e')}
       ORDER BY e.status <> 'ordered', e.ordered_on, e.id`,
    )
    .all(filters.overdue ? 1 : 0, overdueCutoff(today), filters.ownerId) as Engagement[];
}

export function overdueCount(
  db: DatabaseSync,
  sight: Sight,
  ownerId: string | null,
  today: string,
): number {
  const row = db
    .prepare(
      `SELECT count(*) AS n FROM deal_vendors e JOIN deals d ON d.id = e.deal_id
       WHERE e.status = 'ordered' AND e.ordered_on < ?1 AND (?2 IS NULL OR d.owner_id = ?2)
         AND ${visibleSql(sight, 'deal_vendors', 'e')}`,
    )
    .get(overdueCutoff(today), ownerId) as { n: number };
  return row.n;
}

export type Turnaround = { received: number; averageDays: number | null };

/** Received count and average days from ordered to received, computed in SQL. */
export function turnaroundOf(db: DatabaseSync, sight: Sight, vendorId: string): Turnaround {
  const row = db
    .prepare(
      `SELECT count(*) AS received, AVG(julianday(received_on) - julianday(ordered_on)) AS average_days
       FROM deal_vendors dv
       WHERE dv.vendor_id = ? AND dv.status = 'received'
         AND ${visibleSql(sight, 'deal_vendors', 'dv')}`,
    )
    .get(vendorId) as { received: number; average_days: number | null };
  return { received: row.received, averageDays: row.average_days };
}

export type EligibleVendor = { id: string; name: string; status: string; category: string };

/** Vendors that may be engaged (not "do not use"), one row per category they work in. */
export function eligibleVendors(db: DatabaseSync): EligibleVendor[] {
  return db
    .prepare(
      `SELECT v.id, c.legal_name AS name, v.status, k.category
       FROM vendors v JOIN companies c ON c.id = v.company_id
       JOIN vendor_categories k ON k.vendor_id = v.id
       WHERE v.status <> 'do_not_use' AND c.archived_at IS NULL
       ORDER BY k.category, c.legal_name COLLATE NOCASE`,
    )
    .all() as EligibleVendor[];
}
