import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { visibleSql } from '../auth/scope.ts';
import { SYSTEM_SIGHT } from '../auth/sight.ts';
import { runCommand } from '../commands/index.ts';
import { RETENTION_ACTOR } from '../commands/retention.ts';
import { addMonths } from '../dates.ts';

export type RetentionSchedule = {
  /** Null: "Keep until deleted by IT". */
  auditLogMonths: number | null;
  activitiesMonths: number | null;
  loggedMailMonths: number | null;
  recordViewsUntilIt: boolean;
  version: number;
};

/** Rows older than their period that the CRM leaves for IT to delete. */
export type PastPeriod = { count: number; oldest: string | null };

type Stored = {
  audit_log_months: number | null;
  activities_months: number | null;
  logged_mail_months: number | null;
  record_views_until_it: number;
  version: number;
};

export function loadRetention(db: DatabaseSync): RetentionSchedule {
  const row = db.prepare("SELECT * FROM retention_schedule WHERE id = 'main'").get() as Stored;
  return {
    auditLogMonths: row.audit_log_months,
    activitiesMonths: row.activities_months,
    loggedMailMonths: row.logged_mail_months,
    recordViewsUntilIt: row.record_views_until_it === 1,
    version: row.version,
  };
}

/** The instant a period of whole months before `now` began. */
export function monthsBefore(now: string, months: number): string {
  return `${addMonths(now.slice(0, 10), -months)}${now.slice(10)}`;
}

/** The audit rows written before the audit log's period; null while it is kept until IT deletes it. */
export function auditPastPeriod(db: DatabaseSync, now: string): PastPeriod | null {
  const months = loadRetention(db).auditLogMonths;
  if (months === null) {
    return null;
  }
  return db
    .prepare('SELECT count(*) AS count, min(at) AS oldest FROM audit_log WHERE at < ?')
    .get(monthsBefore(now, months)) as PastPeriod;
}

/** Activities (notes, calls, meetings, logged email) that happened before their period. */
export function activitiesPastPeriod(db: DatabaseSync, now: string): PastPeriod | null {
  const months = loadRetention(db).activitiesMonths;
  if (months === null) {
    return null;
  }
  return db
    .prepare(
      `SELECT count(*) AS count, min(a.occurred_at) AS oldest FROM activities a
       WHERE a.occurred_at < ? AND ${visibleSql(SYSTEM_SIGHT, 'activities', 'a')}`,
    )
    .get(monthsBefore(now, months)) as PastPeriod;
}

/** Housekeeping: empties logged mail bodies past their period. Nothing while kept until IT deletes them. */
export function clearOldMailBodies(db: DatabaseSync, now = new Date().toISOString()): void {
  const months = loadRetention(db).loggedMailMonths;
  if (months === null) {
    return;
  }
  const before = monthsBefore(now, months);
  const due = db
    .prepare(
      `SELECT 1 FROM mail_messages
       WHERE body_deleted_at IS NULL AND sent_at < ? AND body_text <> '' LIMIT 1`,
    )
    .get(before);
  if (!due) {
    return;
  }
  runCommand(db, RETENTION_ACTOR, {
    command: 'retention.clearMailBodies',
    idempotencyKey: randomUUID(),
    input: { before },
  });
}
