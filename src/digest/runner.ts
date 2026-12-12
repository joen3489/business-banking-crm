import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { DIGEST_ACTOR } from '../commands/digest.ts';
import { runCommand } from '../commands/index.ts';
import { todayIn } from '../dates.ts';
import { configuredTimeZone, utcToLocalInput } from '../domain/time-zone.ts';
import { bodyToHtml } from '../http/email-html.ts';
import type { MailDeps } from '../mail/access-token.ts';
import { SendError, userSender } from '../microsoft/send.ts';
import { buildSummary } from '../reports/summary.ts';
import { buildDigest } from './content.ts';
import { digestMessage, summaryMessage } from './text.ts';
import type { Message } from './text.ts';

export type DigestDeps = MailDeps & {
  /** The CRM's public address, for the links in the email (`CRM_PUBLIC_ORIGIN`). */
  origin: string;
  /** Tests set the clock. */
  clock?: () => Date;
  /** Sending on; absent means `CRM_MS_SEND=1` decides. */
  send?: boolean;
};

export type DigestRun = { sent: number; skipped: number; failed: number };
type Kind = 'daily' | 'monday';

/** A digest goes out any time in the three hours from the chosen hour, so a late restart still sends it. */
const WINDOW_HOURS = 3;
const MONDAY_HOUR = 7;

type Candidate = { id: string; display_name: string; role: Actor['role']; mailbox: string };
type Context = { db: DatabaseSync; deps: DigestDeps; now: Date; today: string };

function command(name: string, context: Context, input: Record<string, unknown>) {
  return runCommand(context.db, DIGEST_ACTOR, {
    command: name,
    idempotencyKey: randomUUID(),
    input,
  }) as { outcome?: string };
}

type Rule = { sql: string; params: number[] };

/** When each kind is due: the daily digest on weekdays from the person's hour, the summary on Monday at 7. */
function ruleFor(kind: Kind, hour: number, weekday: number): Rule | null {
  if (kind === 'monday') {
    return weekday === 1
      ? {
          sql: `p.monday_summary = 1 AND u.role IN ('admin', 'manager') AND ? >= ? AND ? < ?`,
          params: [hour, MONDAY_HOUR, hour, MONDAY_HOUR + WINDOW_HOURS],
        }
      : null;
  }
  return weekday >= 1 && weekday <= 5
    ? {
        sql: 'p.enabled = 1 AND ? >= p.send_hour AND ? < p.send_hour + ?',
        params: [hour, hour, WINDOW_HOURS],
      }
    : null;
}

/** People whose digest is due now and not yet claimed for today: own active connection, active account. */
function dueFor(context: Context, kind: Kind, hour: number, weekday: number): Candidate[] {
  const rule = ruleFor(kind, hour, weekday);
  if (!rule) {
    return [];
  }
  return context.db
    .prepare(
      `SELECT u.id, u.display_name, u.role, c.mailbox
       FROM digest_preferences p JOIN users u ON u.id = p.id
       JOIN mail_connections c ON c.user_id = u.id AND c.status = 'active'
       WHERE u.status = 'active' AND ${rule.sql}
         AND NOT EXISTS (SELECT 1 FROM digest_sends s WHERE s.user_id = u.id AND s.day = ? AND s.kind = ?)
       ORDER BY u.id`,
    )
    .all(...rule.params, context.today, kind) as Candidate[];
}

function messageFor(
  context: Context,
  person: Candidate,
  kind: Kind,
): { message: Message; count: number } {
  const actor: Actor = { id: person.id, name: person.display_name, role: person.role };
  const { db, deps, now, today } = context;
  if (kind === 'monday') {
    const summary = buildSummary(db, actor, today, null);
    return { message: summaryMessage(summary, deps.origin, today), count: summary.topDeals.length };
  }
  const digest = buildDigest(db, actor, today, now);
  return { message: digestMessage(digest, deps.origin, today), count: digest.count };
}

async function deliver(context: Context, person: Candidate, kind: Kind, run: DigestRun) {
  const key = { userId: person.id, day: context.today, kind };
  const { message, count } = messageFor(context, person, kind);
  const ready =
    count === 0 && kind === 'daily' ? null : await userSender(context.db, context.deps, person.id);
  if (ready && ready.status !== 'ok') {
    return;
  }
  const claim = command('digest.claimSend', context, { ...key, itemCount: count });
  if (claim.outcome === 'taken') {
    return;
  }
  if (!ready) {
    command('digest.settleSend', context, { ...key, state: 'skipped' });
    run.skipped += 1;
    return;
  }
  try {
    await ready.sender.send({
      subject: message.subject,
      htmlBody: bodyToHtml(message.text),
      to: [person.mailbox],
      cc: [],
    });
    command('digest.settleSend', context, { ...key, state: 'sent' });
    run.sent += 1;
  } catch (error) {
    command('digest.settleSend', context, { ...key, state: 'failed' });
    run.failed += 1;
    console.error('Digest send failed', error instanceof SendError ? error.kind : 'unknown');
  }
}

/**
 * One pass of the digest runner. Sends each opted-in person's digest once a local day, from their
 * own mailbox to their own address; the claim row is taken before sending, so a restart or a second
 * pass never sends twice. With sending off, nothing is read or sent.
 */
export async function runDigests(db: DatabaseSync, deps: DigestDeps): Promise<DigestRun> {
  const run: DigestRun = { sent: 0, skipped: 0, failed: 0 };
  if (!(deps.send ?? process.env.CRM_MS_SEND === '1')) {
    return run;
  }
  const now = deps.clock?.() ?? new Date();
  const zone = configuredTimeZone();
  const today = todayIn(zone, now);
  const hour = Number(utcToLocalInput(now.toISOString(), zone).slice(11, 13));
  const weekday = new Date(`${today}T12:00:00Z`).getUTCDay();
  const context: Context = { db, deps, now, today };
  for (const kind of ['daily', 'monday'] as const) {
    for (const person of dueFor(context, kind, hour, weekday)) {
      try {
        await deliver(context, person, kind, run);
      } catch (error) {
        console.error('Digest failed', error instanceof Error ? error.name : 'unknown');
      }
    }
  }
  return run;
}

const CHECK_INTERVAL_MS = 60 * 1000;

/** Checks once a minute. Returns a function that stops the timer and waits for the pass in flight. */
export function startDigestRunner(db: DatabaseSync, deps: DigestDeps): () => Promise<void> {
  let running: Promise<void> | null = null;
  const timer = setInterval(() => {
    if (running) {
      return;
    }
    running = runDigests(db, deps)
      .then(() => undefined)
      .catch((error: unknown) => {
        console.error('Digest run failed', error instanceof Error ? error.name : 'unknown');
      })
      .finally(() => {
        running = null;
      });
  }, CHECK_INTERVAL_MS);
  timer.unref();
  return async () => {
    clearInterval(timer);
    await running;
  };
}
