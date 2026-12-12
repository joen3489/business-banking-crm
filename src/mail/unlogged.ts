import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { emailDomain } from '../domain/normalize.ts';
import { AppError } from '../errors.ts';
import { domainOf } from '../enrichment/fields.ts';

export type UnloggedRow = {
  id: string;
  from_address: string;
  from_name: string | null;
  subject: string;
  received_at: string;
};

export type UnloggedList = {
  connectionId: string;
  ownerId: string;
  ownerName: string;
  keep: boolean;
  rows: UnloggedRow[];
};

const LIST_LIMIT = 200;

type Owner = { id: string; user_id: string; display_name: string; keep_unlogged: number };

/**
 * The private list of one connection: the signed-in banker's own, or, for an admin, the one named by
 * `connectionId`. Everyone else, a manager and an analyst included, and any other banker's id, reads
 * as 404, so the list's existence is not revealed.
 */
export function unloggedList(
  db: DatabaseSync,
  actor: Actor,
  connectionId: string | null,
): UnloggedList {
  const owner = db
    .prepare(
      `SELECT c.id, c.user_id, u.display_name, c.keep_unlogged
       FROM mail_connections c JOIN users u ON u.id = c.user_id
       WHERE c.status <> 'disconnected' AND (c.id = ? OR (? IS NULL AND c.user_id = ?))`,
    )
    .get(connectionId, connectionId, actor.id) as Owner | undefined;
  if (!owner || (owner.user_id !== actor.id && actor.role !== 'admin')) {
    throw new AppError(404, 'Page not found');
  }
  const rows = db
    .prepare(
      `SELECT id, from_address, from_name, subject, received_at FROM mail_unlogged
       WHERE connection_id = ? AND dismissed_at IS NULL
       ORDER BY received_at DESC, id LIMIT ${LIST_LIMIT}`,
    )
    .all(owner.id) as UnloggedRow[];
  return {
    connectionId: owner.id,
    ownerId: owner.user_id,
    ownerName: owner.display_name,
    keep: owner.keep_unlogged === 1,
    rows,
  };
}

/** One row of the signed-in banker's own list. Another banker's row, an admin's included, is 404. */
export function ownUnloggedRow(db: DatabaseSync, actor: Actor, id: string): UnloggedRow {
  const row = db
    .prepare(
      `SELECT u.id, u.from_address, u.from_name, u.subject, u.received_at
       FROM mail_unlogged u JOIN mail_connections c ON c.id = u.connection_id
       WHERE u.id = ? AND c.user_id = ? AND c.status <> 'disconnected' AND u.dismissed_at IS NULL`,
    )
    .get(id, actor.id) as UnloggedRow | undefined;
  if (!row) {
    throw new AppError(404, 'Message not found');
  }
  return row;
}

/** How many messages wait on the banker's own list (for the link on the Outlook page). */
export function unloggedCount(db: DatabaseSync, connectionId: string): number {
  const row = db
    .prepare(
      'SELECT count(*) AS n FROM mail_unlogged WHERE connection_id = ? AND dismissed_at IS NULL',
    )
    .get(connectionId) as { n: number };
  return row.n;
}

/** First and last name from a display name; nothing when the name is blank or an address. */
export function splitName(name: string | null): { firstName: string; lastName: string } {
  const text = (name ?? '').replace(/["<>]/g, ' ').trim();
  if (!text || text.includes('@')) {
    return { firstName: '', lastName: '' };
  }
  if (text.includes(',')) {
    const [last = '', first = ''] = text.split(',', 2);
    return { firstName: first.trim(), lastName: last.trim() };
  }
  const cut = text.lastIndexOf(' ');
  return cut < 0
    ? { firstName: text, lastName: '' }
    : { firstName: text.slice(0, cut).trim(), lastName: text.slice(cut + 1).trim() };
}

/**
 * The one company whose website domain (or saved website) is exactly the sender's domain; none when
 * there are none or several.
 */
export function guessCompany(db: DatabaseSync, address: string): string {
  const domain = emailDomain(address);
  if (!domain) {
    return '';
  }
  const like = `%${domain.replace(/[\\%_]/g, '\\$&')}%`;
  const candidates = db
    .prepare(
      `SELECT id, website, website_domain FROM companies
       WHERE archived_at IS NULL AND (website_domain = ? OR lower(website) LIKE ? ESCAPE '\\')`,
    )
    .all(domain, like) as { id: string; website: string | null; website_domain: string | null }[];
  const exact = candidates.filter(
    (row) => row.website_domain === domain || domainOf(row.website) === domain,
  );
  return exact.length === 1 ? (exact[0]?.id ?? '') : '';
}

/** A subject as a deal name suggestion: without "Re:" or "Fwd:" and at most 200 characters. */
export function dealNameFrom(subject: string): string {
  return subject
    .replace(/^(\s*(re|fw|fwd)\s*:\s*)+/i, '')
    .trim()
    .slice(0, 200);
}
