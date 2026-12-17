import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { Actor } from '../auth/actor.ts';
import { SIGHT_CHECKED } from '../auth/scope.ts';
import { SYSTEM_SIGHT } from '../auth/sight.ts';
import { addDays } from '../domain/key-dates.ts';
import { isLendingProduct, productRows } from '../domain/products.ts';
import { dateText } from '../domain/time-format.ts';
import { AppError } from '../errors.ts';
import { depositsOf } from '../http/pages/prep-facts.ts';
import { formatWholeDollars } from '../money.ts';
import { defineCommand } from './gateway.ts';
import type { AuditEntry, CommandRegistry } from './gateway.ts';
import {
  WRITERS,
  idField,
  isoDate,
  optionalCount,
  reload,
  requireRow,
  updateRow,
  versionOf,
} from './shared.ts';
import type { Row } from './shared.ts';

/** The check runs this many days after the deal's loan is booked. */
export const PROMISE_CHECK_DAYS = 90;
const KEY_PREFIX = 'promise:';

export const PROMISE_ACTOR: Actor = {
  id: 'system:promises',
  name: 'Promised relationship check',
  role: 'admin',
  via: 'system:promises',
};

export const promiseKey = (dealId: string): string => `${KEY_PREFIX}${dealId}`;

/** Treasury products, the ones a lending deal can promise. */
export function treasuryProducts(db: DatabaseSync): { key: string; label: string }[] {
  return productRows(db)
    .filter((row) => row.family === 'treasury' && !row.archived_at)
    .map((row) => ({ key: row.key, label: row.label }));
}

/** "ACH origination, Positive pay": the stored keys as their labels, in catalog order. */
export function treasuryLabels(db: DatabaseSync, stored: string | null): string[] {
  const keys = (stored ?? '').split(',').filter(Boolean);
  return productRows(db)
    .filter((row) => keys.includes(row.key))
    .map((row) => row.label);
}

type DealHead = Row & { product: string; pipeline_id: string };

/**
 * The relationship promised on a lending deal: expected deposits (cents) and expected treasury
 * products. Empty deposits and no products clear the promise.
 */
const setPromise = defineCommand({
  schema: z.strictObject({
    id: idField,
    expectedDepositsCents: optionalCount,
    expectedTreasury: z.array(z.string().min(1).max(80)).max(30).default([]),
  }),
  roles: WRITERS,
  currentVersion: versionOf('deals'),
  handler: ({ db, input, now }) => {
    const before = requireRow<DealHead>(db, 'deals', input.id, 'Deal');
    if (!isLendingProduct(db, before.product)) {
      throw new AppError(400, 'Only a lending deal carries a promised relationship');
    }
    const allowed = new Set(treasuryProducts(db).map((row) => row.key));
    const unknown = input.expectedTreasury.find((key) => !allowed.has(key));
    if (unknown) {
      throw new AppError(400, 'Choose treasury products from the list');
    }
    const treasury = [...new Set(input.expectedTreasury)].join(',');
    updateRow(db, 'deals', before.id, now, {
      expected_deposits_cents: input.expectedDepositsCents,
      expected_treasury: treasury || null,
    });
    return reload(db, 'deals', 'deal', before.id, before);
  },
});

type PromisedDeal = {
  id: string;
  name: string;
  owner_id: string | null;
  company_id: string;
  legal_name: string;
  expected_deposits_cents: number;
  expected_treasury: string | null;
  booked_on: string;
};

/**
 * Deals with promised deposits whose first booked loan is at least 90 days old and whose check has
 * not opened a task yet. The check runs as the system, so it reads every team.
 */
export function promisesDue(db: DatabaseSync, today: string): PromisedDeal[] {
  return db
    .prepare(
      `SELECT ${SIGHT_CHECKED} d.id, d.name, d.owner_id, d.company_id, c.legal_name,
              d.expected_deposits_cents, d.expected_treasury, b.booked_on
       FROM deals d JOIN companies c ON c.id = d.company_id
       JOIN (SELECT l.deal_id, min(COALESCE(l.originated_on, substr(l.created_at, 1, 10))) AS booked_on
             FROM loans l WHERE l.deal_id IS NOT NULL AND l.status = 'booked' AND l.archived_at IS NULL
             GROUP BY l.deal_id) b ON b.deal_id = d.id
       WHERE d.expected_deposits_cents > 0 AND d.archived_at IS NULL AND b.booked_on <= ?
         AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.system_key = '${KEY_PREFIX}' || d.id)
       ORDER BY b.booked_on, d.id`,
    )
    .all(addDays(today, -PROMISE_CHECK_DAYS)) as PromisedDeal[];
}

function activeOwner(db: DatabaseSync, ownerId: string | null): string | null {
  if (!ownerId) {
    return null;
  }
  const row = db.prepare('SELECT status FROM users WHERE id = ?').get(ownerId) as
    { status: string } | undefined;
  return row && row.status !== 'disabled' ? ownerId : null;
}

function promiseNotes(db: DatabaseSync, deal: PromisedDeal, actual: string, source: string) {
  const treasury = treasuryLabels(db, deal.expected_treasury);
  const lines = [
    `${deal.name} was won with an expected ${formatWholeDollars(deal.expected_deposits_cents)} in deposits.`,
    `Tableau shows ${actual} (${source}). The loan was booked on ${dateText(deal.booked_on)}; this check runs ${PROMISE_CHECK_DAYS} days after booking.`,
  ];
  if (treasury.length > 0) {
    lines.push(`Treasury products expected: ${treasury.join(', ')}.`);
  }
  return lines.join('\n');
}

/** Opens the owner's task for one deal when Tableau's deposits are below the promise. */
function checkOne(db: DatabaseSync, deal: PromisedDeal, today: string, now: string) {
  const deposits = depositsOf(db, SYSTEM_SIGHT, deal.company_id);
  if (!deposits || deposits.cents >= deal.expected_deposits_cents) {
    return null;
  }
  const id = randomUUID();
  const actual = formatWholeDollars(deposits.cents);
  db.prepare(
    `${SIGHT_CHECKED} INSERT OR IGNORE INTO tasks
       (id, title, type, owner_id, due_on, notes, company_id, deal_id, system_key, created_by,
        version, created_at, updated_at)
     VALUES (?, ?, 'follow_up', ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
  ).run(
    id,
    `Promised deposits not in yet: ${deal.legal_name}`,
    activeOwner(db, deal.owner_id),
    today,
    promiseNotes(db, deal, actual, deposits.source),
    deal.company_id,
    deal.id,
    promiseKey(deal.id),
    PROMISE_ACTOR.id,
    now,
    now,
  );
  const after = db.prepare(`${SIGHT_CHECKED} SELECT * FROM tasks WHERE id = ?`).get(id);
  return after ? ({ recordType: 'task', recordId: id, before: null, after } as AuditEntry) : null;
}

/**
 * The daily check: for each deal due, compares the promised deposits with the prep sheet's deposits
 * sum from Tableau and opens one task for the owner when they have not arrived. A company with no
 * deposits column marked in Tableau is skipped, and checked again on a later day.
 */
const sweep = defineCommand({
  schema: z.strictObject({ today: isoDate }),
  roles: ['admin'],
  internal: true,
  handler: ({ db, actor, input, now }) => {
    if (actor.id !== PROMISE_ACTOR.id) {
      throw new AppError(403, 'Only the daily promised relationship check opens these tasks');
    }
    const opened = promisesDue(db, input.today).flatMap(
      (deal) => checkOne(db, deal, input.today, now) ?? [],
    );
    return {
      recordType: 'promise_sweep',
      recordId: input.today,
      before: null,
      after: { opened: opened.length },
      result: { opened: opened.length },
      related: opened,
      skipAudit: opened.length === 0,
    };
  },
});

/** True when the daily check would open a task; the run skips the command otherwise. */
export function promiseWorkPending(db: DatabaseSync, today: string): boolean {
  return promisesDue(db, today).some((deal) => {
    const deposits = depositsOf(db, SYSTEM_SIGHT, deal.company_id);
    return deposits !== null && deposits.cents < deal.expected_deposits_cents;
  });
}

export const dealPromiseCommands: CommandRegistry = {
  'deal.setPromise': setPromise,
  'deal.promiseSweep': sweep,
};
