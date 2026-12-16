import { visibleSql } from '../auth/scope.ts';
import type { Sight } from '../auth/sight.ts';
import { configuredDateOf } from '../dates.ts';
import { localInputToUtc } from './time-zone.ts';
import { addDays } from './key-dates.ts';

/** The "not contacted in N days" choices every list offers. */
export const CONTACT_DAY_CHOICES = [7, 14, 30, 60, 90] as const;

export type RecordKind = 'contact' | 'company' | 'source';

/** A call, a meeting or an email counts as contact; a note does not. */
const CONTACT_KINDS = "('email', 'call', 'meeting')";

/** The one clock in SQL: now, in the stored timestamp format. */
const NOW_SQL = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";

/** An activity counts as contact or a touch only once its time has come; a booked meeting does not. */
export function happenedSql(alias: string): string {
  return `${alias}.occurred_at <= ${NOW_SQL}`;
}

/**
 * SQL for the time of the latest call, meeting or email linked to the record whose id is
 * `idColumn` (for example `t.id`) that has happened, is not hidden and that `sight` can see.
 * Another team's call never sets the date. It is null when there is none.
 */
export function lastContactSql(kind: RecordKind, idColumn: string, sight: Sight): string {
  return `(SELECT max(a.occurred_at) FROM activity_links l JOIN activities a ON a.id = l.activity_id
    WHERE ${linkTest(kind, idColumn)} AND a.hidden_at IS NULL AND a.kind IN ${CONTACT_KINDS}
      AND ${happenedSql('a')} AND ${visibleSql(sight, 'activities', 'a')})`;
}

/** SQL for the start of the soonest meeting still to come, not cancelled, that `sight` can see. */
export function nextMeetingSql(kind: RecordKind, idColumn: string, sight: Sight): string {
  return `(SELECT min(a.occurred_at) FROM activity_links l JOIN activities a ON a.id = l.activity_id
    WHERE ${linkTest(kind, idColumn)} AND a.hidden_at IS NULL AND a.kind = 'meeting'
      AND NOT ${happenedSql('a')} AND ${visibleSql(sight, 'activities', 'a')}
      AND NOT (EXISTS (SELECT 1 FROM calendar_events e WHERE e.activity_id = a.id)
        AND NOT EXISTS (SELECT 1 FROM calendar_events e WHERE e.activity_id = a.id AND e.cancelled = 0)))`;
}

/** SQL for a deal's last touch: its latest activity that has happened and `sight` can see. */
export function lastTouchSql(dealColumn: string, sight: Sight): string {
  return `(SELECT max(a.occurred_at) FROM activities a
     JOIN activity_links l ON l.activity_id = a.id
    WHERE l.deal_id = ${dealColumn} AND a.hidden_at IS NULL AND ${happenedSql('a')}
      AND ${visibleSql(sight, 'activities', 'a')})`;
}

/** Which links count: the record's own, and for a referral source also those of its contact or company. */
function linkTest(kind: RecordKind, idColumn: string): string {
  if (kind === 'source') {
    const linked = (column: string) =>
      `l.${column} = (SELECT ${column} FROM referral_sources WHERE id = ${idColumn})`;
    return `(l.referral_source_id = ${idColumn} OR ${linked('contact_id')} OR ${linked('company_id')})`;
  }
  return `l.${kind === 'contact' ? 'contact_id' : 'company_id'} = ${idColumn}`;
}

/** The number of days from `last` to `today` in the configured time zone; null when never contacted. */
export function daysSinceContact(last: string | null, today: string): number | null {
  if (!last) {
    return null;
  }
  const from = Date.parse(`${configuredDateOf(last)}T00:00:00Z`);
  return Math.round((Date.parse(`${today}T00:00:00Z`) - from) / 86_400_000);
}

/** Reads the filter value: one of the offered day counts, or 0 for no filter. */
export function contactDaysFrom(raw: string | null | undefined): number {
  const days = Number(raw);
  return (CONTACT_DAY_CHOICES as readonly number[]).includes(days) ? days : 0;
}

/**
 * The instant before which a last contact counts as "N or more days ago" on `today`: the start of
 * the local day after that date, so stored UTC times compare directly without a zone conversion.
 */
export function contactCutoff(days: number, today: string): string {
  return localInputToUtc(`${addDays(today, 1 - days)}T00:00`);
}

/** The WHERE clause for "not contacted in N days": never contacted, or contacted N or more days ago. */
export function notContactedClause(
  kind: RecordKind,
  idColumn: string,
  days: number,
  today: string,
  sight: Sight,
): { sql: string; params: string[] } | null {
  if (days <= 0) {
    return null;
  }
  const last = lastContactSql(kind, idColumn, sight);
  return { sql: `(${last} IS NULL OR ${last} < ?)`, params: [contactCutoff(days, today)] };
}
