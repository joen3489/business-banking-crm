import type { DatabaseSync } from 'node:sqlite';
import { visibleSql } from '../auth/scope.ts';
import { SYSTEM_SIGHT } from '../auth/sight.ts';
import { isSensitiveKind } from './feeds.ts';
import type { FeedRow, KeyKind } from './feeds.ts';

type CompanyOnly = { company_id: string | null };

/** The company a member or loan number names in the CRM, or one an admin linked it to. Exact, never fuzzy. */
export function companyOfPlainKey(
  db: DatabaseSync,
  kind: 'member_number' | 'loan_number',
  key: string,
): string | null {
  if (key === '') {
    return null;
  }
  const found =
    kind === 'member_number'
      ? (db
          .prepare(
            'SELECT company_id FROM memberships WHERE member_number = ? AND archived_at IS NULL',
          )
          .get(key) as CompanyOnly | undefined)
      : (db
          .prepare(
            `SELECT l.borrower_company_id AS company_id FROM loans l
             WHERE l.loan_number = ? AND ${visibleSql(SYSTEM_SIGHT, 'loans', 'l')}`,
          )
          .get(key) as CompanyOnly | undefined);
  return found?.company_id ?? companyOfLink(db, kind, key);
}

export function companyOfLink(db: DatabaseSync, kind: KeyKind, keyValue: string): string | null {
  const row = db
    .prepare('SELECT company_id FROM tableau_key_links WHERE kind = ? AND key_value = ?')
    .get(kind, keyValue) as CompanyOnly | undefined;
  return row?.company_id ?? null;
}

export type Resolution =
  | { problem: string }
  | { companyId: string | null; learn: { kind: KeyKind; companyId: string } | null };

type Key = { text: string; cells: Record<string, string> };

/** A tax ID or account number is looked up by its hash; a row that also carries a member or loan number teaches it. */
function resolveSensitive(db: DatabaseSync, feed: FeedRow, key: Key): Resolution {
  const linked = companyOfLink(db, feed.key_kind, key.text);
  const named =
    feed.link_column && feed.link_kind
      ? companyOfPlainKey(db, feed.link_kind, (key.cells[feed.link_column] ?? '').trim())
      : null;
  if (linked && named && linked !== named) {
    return { problem: 'The key and the member or loan number name different clients' };
  }
  const learn = !linked && named ? { kind: feed.key_kind, companyId: named } : null;
  return { companyId: linked ?? named, learn };
}

/**
 * Which client a row is about. A member or loan number is looked up as it is; a row whose two keys
 * name different clients is refused rather than guessed.
 */
export function resolveCompany(db: DatabaseSync, feed: FeedRow, key: Key): Resolution {
  if (isSensitiveKind(feed.key_kind)) {
    return resolveSensitive(db, feed, key);
  }
  const kind = feed.key_kind as 'member_number' | 'loan_number';
  return { companyId: companyOfPlainKey(db, kind, key.text), learn: null };
}

export type RmLookup = (value: string) => string | null;

/** An active user for the text in a report's manager column: the admin's mapping first, then an exact email. */
export function rmLookup(db: DatabaseSync): RmLookup {
  const mapped = db
    .prepare(
      `SELECT m.value_text AS value, u.id FROM tableau_rm_map m
       JOIN users u ON u.id = m.user_id WHERE u.status = 'active'`,
    )
    .all() as { value: string; id: string }[];
  const byMap = new Map(mapped.map((row) => [row.value, row.id]));
  const byEmail = db.prepare("SELECT id FROM users WHERE email = ? AND status = 'active'");
  return (value) => {
    const text = value.trim().toLowerCase();
    if (text === '') {
      return null;
    }
    const email = byEmail.get(text) as { id: string } | undefined;
    return byMap.get(text) ?? email?.id ?? null;
  };
}
