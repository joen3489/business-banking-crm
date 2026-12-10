import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { Actor } from '../auth/actor.ts';
import { addDays } from '../domain/key-dates.ts';
import { AppError } from '../errors.ts';
import { defineCommand } from './gateway.ts';
import type { AuditEntry, CommandRegistry } from './gateway.ts';
import { isoDate, requireRow } from './shared.ts';
import type { Row } from './shared.ts';

/** Review tasks open this many days before the review date. */
export const REVIEW_LEAD_DAYS = 14;

export const VENDOR_REVIEW_ACTOR: Actor = {
  id: 'system:vendor-reviews',
  name: 'Vendor reviews',
  role: 'admin',
  via: 'system:vendor-reviews',
};

const KEY_PREFIX = 'vendor_review:';

type DueVendor = { id: string; company_id: string; name: string; review_on: string };

export function reviewKey(vendorId: string, reviewOn: string): string {
  return `${KEY_PREFIX}${vendorId}:${reviewOn}`;
}

/** Vendors (not "do not use") whose review date is within the lead time or past. */
function dueVendors(db: DatabaseSync, today: string): DueVendor[] {
  return db
    .prepare(
      `SELECT v.id, v.company_id, c.legal_name AS name, v.review_on
       FROM vendors v JOIN companies c ON c.id = v.company_id
       WHERE v.review_on IS NOT NULL AND v.review_on <= ? AND v.status <> 'do_not_use'
       ORDER BY v.review_on, v.id`,
    )
    .all(addDays(today, REVIEW_LEAD_DAYS)) as DueVendor[];
}

/** Who gets the task: the manager or admin who added the vendor, else the first active manager. */
function reviewOwner(db: DatabaseSync, vendorId: string): string | null {
  const row = db
    .prepare(
      `SELECT u.id FROM users u
       LEFT JOIN vendors v ON v.id = ?1 AND v.created_by = u.id
       WHERE u.status = 'active' AND u.role IN ('manager', 'admin')
       ORDER BY v.id IS NULL, u.role <> 'manager', u.created_at, u.id LIMIT 1`,
    )
    .get(vendorId) as { id: string } | undefined;
  return row?.id ?? null;
}

function openTask(db: DatabaseSync, vendor: DueVendor, now: string): AuditEntry | null {
  const owner = reviewOwner(db, vendor.id);
  if (!owner) {
    return null;
  }
  const id = randomUUID();
  const inserted = db
    .prepare(
      `INSERT OR IGNORE INTO tasks
         (id, title, type, owner_id, due_on, company_id, system_key, created_by,
          version, created_at, updated_at)
       VALUES (?, ?, 'annual_review', ?, ?, ?, ?, ?, 1, ?, ?)`,
    )
    .run(
      id,
      `Review vendor ${vendor.name}`,
      owner,
      vendor.review_on,
      vendor.company_id,
      reviewKey(vendor.id, vendor.review_on),
      VENDOR_REVIEW_ACTOR.id,
      now,
      now,
    );
  if (inserted.changes === 0) {
    return null;
  }
  const after = requireRow<Row>(db, 'tasks', id, 'Task');
  return { recordType: 'task', recordId: id, before: null, after };
}

/**
 * Cancels open review tasks of a vendor whose key names a date other than the vendor's current
 * review date (the date moved, was cleared, or the vendor is now "do not use").
 */
export function closeStaleReviewTasks(
  db: DatabaseSync,
  vendorId: string,
  now: string,
): AuditEntry[] {
  const vendor = db.prepare('SELECT review_on, status FROM vendors WHERE id = ?').get(vendorId) as
    { review_on: string | null; status: string } | undefined;
  const keep =
    vendor && vendor.status !== 'do_not_use' && vendor.review_on
      ? reviewKey(vendorId, vendor.review_on)
      : '';
  const stale = db
    .prepare(
      `SELECT * FROM tasks WHERE status = 'open' AND system_key LIKE ? AND system_key <> ?
       ORDER BY id`,
    )
    .all(`${KEY_PREFIX}${vendorId}:%`, keep) as Row[];
  return stale.map((before) => {
    db.prepare(
      `UPDATE tasks SET status = 'cancelled', completed_at = ?1, updated_at = ?1,
         version = version + 1 WHERE id = ?2`,
    ).run(now, before.id);
    return {
      recordType: 'task',
      recordId: String(before.id),
      before,
      after: requireRow<Row>(db, 'tasks', String(before.id), 'Task'),
    };
  });
}

const sweep = defineCommand({
  schema: z.strictObject({ today: isoDate }),
  roles: ['admin'],
  handler: ({ db, actor, input, now }) => {
    if (actor.id !== VENDOR_REVIEW_ACTOR.id) {
      throw new AppError(403, 'Only the daily vendor review run opens review tasks');
    }
    const vendors = dueVendors(db, input.today);
    const opened = vendors.flatMap((vendor) => openTask(db, vendor, now) ?? []);
    const all = db.prepare('SELECT id FROM vendors').all() as { id: string }[];
    const closed = all.flatMap((vendor) => closeStaleReviewTasks(db, vendor.id, now));
    return {
      recordType: 'vendor_review_sweep',
      recordId: input.today,
      before: null,
      after: { opened: opened.length, closed: closed.length },
      result: { opened: opened.length, closed: closed.length },
      related: [...opened, ...closed],
    };
  },
});

export const vendorReviewCommands: CommandRegistry = { 'vendor.reviewSweep': sweep };

/** True when a run would open or close a review task; the daily run skips the command otherwise. */
export function reviewWorkPending(db: DatabaseSync, today: string): boolean {
  const missing = dueVendors(db, today).some(
    (vendor) =>
      !db
        .prepare('SELECT 1 FROM tasks WHERE system_key = ?')
        .get(reviewKey(vendor.id, vendor.review_on)),
  );
  const stale = db
    .prepare(
      `SELECT 1 FROM tasks t
       WHERE t.status = 'open' AND t.system_key LIKE ?
         AND NOT EXISTS (SELECT 1 FROM vendors v
                         WHERE v.status <> 'do_not_use' AND v.review_on IS NOT NULL
                           AND t.system_key = 'vendor_review:' || v.id || ':' || v.review_on)`,
    )
    .get(`${KEY_PREFIX}%`);
  return missing || stale !== undefined;
}
