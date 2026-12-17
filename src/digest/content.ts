import { unseenNotices } from '../http/notices.ts';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { visibleSql } from '../auth/scope.ts';
import { sightOf } from '../auth/sight.ts';
import { addDays, listKeyDates } from '../domain/key-dates.ts';
import { dateText, stampText } from '../domain/time-format.ts';
import { localInputToUtc } from '../domain/time-zone.ts';
import { ownMeetingsBetween } from '../http/pages/calendar.ts';
import { companyPath, dealPath, taskPath } from '../http/paths.ts';
import { dueForTouch, touchReason } from '../domain/touch.ts';
import { ownStuckDeals } from '../http/pages/today-attention.ts';
import { dueTodayTasks, overdueTasks } from '../http/pages/today-sections.ts';
import { linkedRecords } from '../http/pages/timeline-links.ts';

export type DigestItem = { text: string; path: string };
export type DigestSection = { title: string; items: DigestItem[]; more: number };
export type Digest = { sections: DigestSection[]; count: number };

const SECTION_LIMIT = 10;
const MATURITY_DAYS = 30;

function section(title: string, items: DigestItem[]): DigestSection[] {
  return items.length === 0
    ? []
    : [
        {
          title,
          items: items.slice(0, SECTION_LIMIT),
          more: Math.max(0, items.length - SECTION_LIMIT),
        },
      ];
}

type TaskLike = { id: string; title: string; due_on: string | null; company_name: string | null };

function taskItems(tasks: TaskLike[], showDue: boolean): DigestItem[] {
  return tasks.map((task) => {
    const due = showDue && task.due_on ? ` (due ${dateText(task.due_on)})` : '';
    const company = task.company_name ? `, ${task.company_name}` : '';
    return { text: `${task.title}${company}${due}`, path: taskPath(task.id) };
  });
}

function meetingItems(db: DatabaseSync, actor: Actor, today: string, now: Date): DigestItem[] {
  const start = Date.parse(localInputToUtc(`${today}T00:00`)) - 1;
  const end = localInputToUtc(`${addDays(today, 1)}T00:00`);
  const meetings = ownMeetingsBetween(db, actor, new Date(start).toISOString(), end);
  const links = linkedRecords(
    db,
    sightOf(db, actor),
    meetings.map((meeting) => meeting.activity_id),
  );
  return meetings.map((meeting) => {
    const company = links.find(
      (link) => link.activityId === meeting.activity_id && link.key === 'companyId',
    );
    const where = company ? `, ${company.name}` : '';
    return {
      text: `${stampText(meeting.start_at, now)} ${meeting.subject ?? 'Meeting'}${where}`,
      path: company ? company.path : '/',
    };
  });
}

type AssignedDeal = { id: string; name: string; company_name: string };

/** Open deals someone else gave the user (or created for them) since the start of yesterday. */
function assignedItems(db: DatabaseSync, actor: Actor, today: string): DigestItem[] {
  const since = localInputToUtc(`${addDays(today, -1)}T00:00`);
  const deals = db
    .prepare(
      `SELECT DISTINCT d.id, d.name, c.legal_name AS company_name
       FROM deal_events e JOIN deals d ON d.id = e.deal_id JOIN companies c ON c.id = d.company_id
       WHERE e.kind IN ('owner', 'created') AND e.owner_id = ? AND e.actor_id <> ? AND e.at >= ?
         AND d.owner_id = ? AND d.status = 'open' AND ${visibleSql(sightOf(db, actor), 'deals', 'd')}
       ORDER BY d.name COLLATE NOCASE, d.id`,
    )
    .all(actor.id, actor.id, since, actor.id) as AssignedDeal[];
  return deals.map((deal) => ({
    text: `${deal.name}, ${deal.company_name}`,
    path: dealPath(deal.id),
  }));
}

/** Notes a colleague asked the person to look at, still unopened, as on Today. */
function noticeItems(db: DatabaseSync, actor: Actor): DigestItem[] {
  return unseenNotices(db, actor).map((notice) => ({
    text: `${notice.sender} mentioned you on ${notice.recordName}: ${notice.title}`,
    path: notice.path,
  }));
}

function stuckItems(db: DatabaseSync, actor: Actor, today: string): DigestItem[] {
  return ownStuckDeals(db, actor, today).map(({ deal, reasons }) => ({
    text: `${deal.name}, ${deal.company_name}: ${reasons.join('; ')}`,
    path: dealPath(deal.id),
  }));
}

/** The person's own tiered companies past their cadence, as on Today. */
function touchItems(db: DatabaseSync, actor: Actor, today: string): DigestItem[] {
  return dueForTouch(db, sightOf(db, actor), today, { ownerId: actor.id }).map((row) => ({
    text: `${row.legal_name}: ${touchReason(row, today)}`,
    path: companyPath(row.id),
  }));
}

function loanDateItems(
  db: DatabaseSync,
  actor: Actor,
  today: string,
  kind: 'maturity' | 'tickler',
): DigestItem[] {
  const dates = listKeyDates(db, {
    sight: sightOf(db, actor),
    today,
    days: MATURITY_DAYS,
    kind,
    mineId: actor.id,
    upcomingOnly: true,
  });
  return dates.map((date) => ({
    text: `${date.title}: ${date.detail}, ${dateText(date.on)}`,
    path: date.href,
  }));
}

/**
 * What a person's digest holds right now, built from the same queries as Today and everything
 * through the person's own sight. Empty sections are left out.
 */
export function buildDigest(db: DatabaseSync, actor: Actor, today: string, now: Date): Digest {
  const sections = [
    ...section('For you', noticeItems(db, actor)),
    ...section('Overdue tasks', taskItems(overdueTasks(db, actor, today), true)),
    ...section('Due today', taskItems(dueTodayTasks(db, actor, today), false)),
    ...section("Today's meetings", meetingItems(db, actor, today, now)),
    ...section('Deals assigned to you since yesterday', assignedItems(db, actor, today)),
    ...section('Stuck deals', stuckItems(db, actor, today)),
    ...section('Relationships due for a touch', touchItems(db, actor, today)),
    ...section('Maturities in the next 30 days', loanDateItems(db, actor, today, 'maturity')),
    ...section('Ticklers due in the next 30 days', loanDateItems(db, actor, today, 'tickler')),
  ];
  const count = sections.reduce((total, one) => total + one.items.length + one.more, 0);
  return { sections, count };
}

export const NOTHING_TODAY = 'Nothing needs you today.';
