import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { visibleSql } from '../auth/scope.ts';
import { sightOf } from '../auth/sight.ts';
import { runCommand } from '../commands/index.ts';
import { activityTitle } from '../domain/activity-title.ts';
import { logError } from '../ops/log-error.ts';
import { activityPath } from './pages/timeline.ts';
import { linkedRecords } from './pages/timeline-links.ts';
import type { LinkedRecord } from './pages/timeline-links.ts';

/** A note, call or meeting someone asked this person to look at, still unopened. */
export type Notice = {
  id: string;
  activityId: string;
  sender: string;
  title: string;
  sentAt: string;
  /** "Larkspur Dental": the deal it is on, else its loan, company, contact or referral source. */
  recordName: string;
  path: string;
};

type NoticeRow = {
  id: string;
  activity_id: string;
  sender: string | null;
  kind: string;
  subject: string | null;
  body: string | null;
  created_at: string;
};

const ORDER = ['dealId', 'loanId', 'companyId', 'contactId', 'referralSourceId'];

function mainRecord(links: LinkedRecord[], activityId: string): LinkedRecord | undefined {
  const own = links.filter((link) => link.activityId === activityId);
  return [...own].sort((left, right) => ORDER.indexOf(left.key) - ORDER.indexOf(right.key))[0];
}

/**
 * This person's unopened notices, newest first. A notice whose activity has left their sight (moved
 * behind a wall, or hidden) is not listed: the "For you" list only ever names what they may open.
 */
export function unseenNotices(db: DatabaseSync, actor: Actor): Notice[] {
  const sight = sightOf(db, actor);
  const rows = db
    .prepare(
      `SELECT n.id, n.activity_id, u.display_name AS sender, a.kind, a.subject, a.body, n.created_at
       FROM activity_notices n
       JOIN activities a ON a.id = n.activity_id AND a.hidden_at IS NULL
         AND ${visibleSql(sight, 'activities', 'a')}
       LEFT JOIN users u ON u.id = n.sent_by
       WHERE n.user_id = ? AND n.seen_at IS NULL AND ${visibleSql(sight, 'activity_notices', 'n')}
       ORDER BY n.created_at DESC, n.id`,
    )
    .all(actor.id) as NoticeRow[];
  const links = linkedRecords(
    db,
    sight,
    rows.map((row) => row.activity_id),
  );
  return rows.map((row) => {
    const record = mainRecord(links, row.activity_id);
    return {
      id: row.id,
      activityId: row.activity_id,
      sender: row.sender ?? 'A colleague',
      title: activityTitle(row),
      sentAt: row.created_at,
      recordName: record?.name ?? 'a record',
      path: record ? `${record.path}#timeline` : activityPath(row.activity_id),
    };
  });
}

/** The column of `activity_links` a record page's id sits in, by the page's route pattern. */
const RECORD_COLUMNS: Record<string, string> = {
  '/companies/:id': 'company_id',
  '/contacts/:id': 'contact_id',
  '/deals/:id': 'deal_id',
  '/loans/:id': 'loan_id',
  '/referral-sources/:id': 'referral_source_id',
};

function noticesOpenedBy(db: DatabaseSync, actor: Actor, pattern: string, id: string): string[] {
  const unseen = unseenNotices(db, actor);
  if (pattern === '/activities/:id') {
    return unseen.filter((notice) => notice.activityId === id).map((notice) => notice.id);
  }
  const column = RECORD_COLUMNS[pattern];
  if (!column || unseen.length === 0) {
    return [];
  }
  const sight = sightOf(db, actor);
  const linked = new Set(
    (
      db
        .prepare(
          `SELECT l.activity_id FROM activity_links l
           WHERE l.${column} = ? AND ${visibleSql(sight, 'activity_links', 'l')}`,
        )
        .all(id) as { activity_id: string }[]
    ).map((row) => row.activity_id),
  );
  return unseen.filter((notice) => linked.has(notice.activityId)).map((notice) => notice.id);
}

/**
 * Clears this person's notices once they open the activity, or a record page it is linked to. Runs
 * after the page was answered; a failure never stops the page.
 */
export function clearNoticesOnView(
  db: DatabaseSync,
  actor: Actor,
  pattern: string,
  id: string,
): void {
  if (!id || actor.id.includes(':')) {
    return;
  }
  try {
    const noticeIds = noticesOpenedBy(db, actor, pattern, id);
    if (noticeIds.length === 0) {
      return;
    }
    runCommand(db, actor, {
      command: 'activityNotice.markSeen',
      idempotencyKey: randomUUID(),
      input: { noticeIds },
    });
  } catch (error) {
    logError('Could not clear notices', error);
  }
}
