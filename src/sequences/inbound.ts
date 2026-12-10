import type { DatabaseSync } from 'node:sqlite';
import { visibleSql } from '../auth/scope.ts';
import { SYSTEM_SIGHT } from '../auth/sight.ts';

/** What a stored message needs for the checks: its sender, subject, body and the few headers kept. */
export type InboundMessage = {
  from: { address: string } | null;
  subject: string;
  body: string;
  headers: Record<string, string>;
};

export type InboundKind = 'bounce' | 'auto_reply' | 'normal';

const BOUNCE_SUBJECTS = [
  'undeliverable:',
  'delivery status notification (failure)',
  'mail delivery failed',
  'returned mail',
  'failure notice',
];
const DELAY_WORDS = ['delayed', 'delay', 'will retry', 'still trying'];
const AUTO_SUBJECTS = ['automatic reply:', 'out of office:'];

/** The header names kept from Graph: only what these checks read. */
export const KEPT_HEADERS = [
  'in-reply-to',
  'references',
  'auto-submitted',
  'x-autoreply',
  'x-autorespond',
  'precedence',
  'x-failed-recipients',
  'content-type',
] as const;

const startsWithAny = (text: string, prefixes: string[]): boolean =>
  prefixes.some((prefix) => text.startsWith(prefix));

function isFailureReport(message: InboundMessage, subject: string): boolean {
  const type = (message.headers['content-type'] ?? '').toLowerCase();
  return (
    startsWithAny(subject, BOUNCE_SUBJECTS) ||
    type.includes('delivery-status') ||
    'x-failed-recipients' in message.headers
  );
}

/** A failure report; the daemon as sender is not enough, and delay notices are not failures. */
function isBounce(message: InboundMessage): boolean {
  const subject = message.subject.trim().toLowerCase();
  return !DELAY_WORDS.some((word) => subject.includes(word)) && isFailureReport(message, subject);
}

function isAutoReply(message: InboundMessage): boolean {
  const { headers } = message;
  const submitted = headers['auto-submitted']?.trim().toLowerCase();
  const precedence = headers.precedence?.trim().toLowerCase();
  return (
    submitted === 'auto-replied' ||
    precedence === 'auto_reply' ||
    precedence === 'auto-reply' ||
    'x-autoreply' in headers ||
    'x-autorespond' in headers ||
    startsWithAny(message.subject.trim().toLowerCase(), AUTO_SUBJECTS)
  );
}

/** Deterministic: a non-delivery report, an automatic reply (out of office), or ordinary mail. */
export function classifyInbound(message: InboundMessage): InboundKind {
  if (isBounce(message)) {
    return 'bounce';
  }
  return isAutoReply(message) ? 'auto_reply' : 'normal';
}

export type BouncedSend = { enrollmentId: string; contactId: string; email: string; open: boolean };

type EnrollmentHit = { id: string; contact_id: string; email: string; status: string };

const toHit = (row: EnrollmentHit): BouncedSend => ({
  enrollmentId: row.id,
  contactId: row.contact_id,
  email: row.email,
  open: row.status === 'active' || row.status === 'paused',
});

/** Message ids a header names, with and without angle brackets. */
function referencedIds(message: InboundMessage): string[] {
  const text = `${message.headers['in-reply-to'] ?? ''} ${message.headers.references ?? ''}`;
  return text
    .split(/\s+/)
    .filter(Boolean)
    .flatMap((id) => {
      const bare = id.replace(/^<|>$/g, '');
      return [bare, `<${bare}>`];
    });
}

function byReference(db: DatabaseSync, userId: string, ids: string[]): BouncedSend | null {
  if (ids.length === 0) {
    return null;
  }
  const marks = ids.map(() => '?').join(', ');
  const row = db
    .prepare(
      `SELECT e.id, e.contact_id, e.email, e.status FROM sequence_sends s
       JOIN sequence_enrollments e ON e.id = s.enrollment_id
       WHERE ${visibleSql(SYSTEM_SIGHT, 'sequence_sends', 's')} AND e.enrolled_by = ? AND s.internet_message_id IN (${marks})
       ORDER BY s.sent_at DESC LIMIT 1`,
    )
    .get(userId, ...ids) as EnrollmentHit | undefined;
  return row ? toHit(row) : null;
}

/** Whole addresses in a text: split on characters that cannot be part of an address. */
function addressesIn(text: string): Set<string> {
  const words = text.toLowerCase().split(/[^a-z0-9.!#$%&'*+/=?^_`{|}~@-]+/);
  return new Set(
    words.map((word) => word.replace(/^[.-]+|[.-]+$/g, '')).filter((w) => w.includes('@')),
  );
}

function byRecipient(
  db: DatabaseSync,
  userId: string,
  message: InboundMessage,
): BouncedSend | null {
  const failed = message.headers['x-failed-recipients'];
  const found = addressesIn(failed ? failed : message.body);
  const open = db
    .prepare(
      `SELECT id, contact_id, email, status FROM sequence_enrollments
       WHERE ${visibleSql(SYSTEM_SIGHT, 'sequence_enrollments', 'sequence_enrollments')}
         AND enrolled_by = ? AND status IN ('active', 'paused') ORDER BY started_at, id`,
    )
    .all(userId) as EnrollmentHit[];
  const hits = open.filter((row) => found.has(row.email.toLowerCase()));
  const addresses = new Set(hits.map((row) => row.email.toLowerCase()));
  return addresses.size === 1 && hits[0] ? toHit(hits[0]) : null;
}

/**
 * The sequence send a non-delivery report is about, among this banker's own enrollments only: a
 * header naming a stored sent message id, else the address of an open enrollment in the report body.
 * Null when it references nothing of ours.
 */
export function findBouncedSend(
  db: DatabaseSync,
  userId: string,
  message: InboundMessage,
): BouncedSend | null {
  return byReference(db, userId, referencedIds(message)) ?? byRecipient(db, userId, message);
}
