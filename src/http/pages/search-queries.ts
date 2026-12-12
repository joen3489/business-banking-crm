import { visibleSql } from '../../auth/scope.ts';
import type { Sight } from '../../auth/sight.ts';
import { normalizeName, normalizePhone } from '../../domain/normalize.ts';
import { companyPath, contactPath, dealPath, loanPath, referralSourcePath } from '../paths.ts';
import { likePattern } from './filters.ts';
import { LIKE, wordMatch, wordsOf } from './search-match.ts';
import type { Clause } from './search-match.ts';
import { configuredDateOf } from '../../dates.ts';
import { dateText } from '../../domain/time-format.ts';

export type SearchHit = { href: string; title: string; detail: string };
export type Row = Record<string, string | null>;
export type Query = { sql: string; params: string[]; hit: (row: Row) => SearchHit };

const text = (value: string | null | undefined): string => value ?? '';

export function companyQuery(query: string): Query {
  const match = wordMatch("coalesce(legal_name, '') || ' ' || coalesce(dba_name, '')", query);
  const name = likePattern(normalizeName(query) || query.toLowerCase());
  return {
    sql: `SELECT id, legal_name AS title,
            coalesce(dba_name || ' · ', '') ||
              coalesce('Manager: ' || (SELECT display_name FROM users u WHERE u.id = companies.owner_id), '')
              AS detail FROM companies
          WHERE archived_at IS NULL AND (${match.sql} OR name_normalized ${LIKE})
          ORDER BY legal_name COLLATE NOCASE, id`,
    params: [...match.params, name],
    hit: (row) => ({
      href: companyPath(text(row.id)),
      title: text(row.title),
      detail: text(row.detail),
    }),
  };
}

export function contactQuery(query: string): Query {
  const match = wordMatch('t.display_name', query);
  const email = likePattern(query.toLowerCase());
  const name = likePattern(normalizeName(query) || query.toLowerCase());
  const digits = normalizePhone(query);
  const phone = digits.length >= 3 ? likePattern(digits) : null;
  const phoneClause = phone
    ? `OR EXISTS (SELECT 1 FROM contact_methods m WHERE m.contact_id = t.id
         AND m.kind = 'phone' AND m.value_normalized ${LIKE})`
    : '';
  return {
    sql: `SELECT t.id, t.display_name AS title, coalesce(t.title, '') AS detail FROM contacts t
          WHERE t.archived_at IS NULL
            AND (${match.sql} OR t.name_normalized ${LIKE}
              OR EXISTS (SELECT 1 FROM contact_methods m WHERE m.contact_id = t.id
                AND m.kind = 'email' AND m.value_normalized ${LIKE}) ${phoneClause})
          ORDER BY t.display_name COLLATE NOCASE, t.id`,
    params: [...match.params, name, email, ...(phone ? [phone] : [])],
    hit: (row) => ({
      href: contactPath(text(row.id)),
      title: text(row.title),
      detail: text(row.detail),
    }),
  };
}

export function memberQuery(query: string): Query {
  return {
    sql: `SELECT m.id, m.member_number AS title, coalesce(c.legal_name, p.display_name) AS detail,
                 m.company_id, m.contact_id
          FROM memberships m LEFT JOIN companies c ON c.id = m.company_id
          LEFT JOIN contacts p ON p.id = m.contact_id
          WHERE m.archived_at IS NULL AND m.member_number ${LIKE} ORDER BY m.member_number, m.id`,
    params: [likePattern(query)],
    hit: (row) => ({
      href: row.company_id ? companyPath(row.company_id) : contactPath(text(row.contact_id)),
      title: text(row.title),
      detail: text(row.detail),
    }),
  };
}

function simple(sql: string, clause: Clause, path: (id: string) => string): Query {
  return {
    sql,
    params: clause.params,
    hit: (row) => ({ href: path(text(row.id)), title: text(row.title), detail: text(row.detail) }),
  };
}

export function dealQuery(sight: Sight, query: string): Query {
  const match = wordMatch('d.name', query);
  return simple(
    `SELECT d.id, d.name AS title, d.status AS detail FROM deals d
     WHERE ${match.sql} AND ${visibleSql(sight, 'deals', 'd')}
     ORDER BY d.name COLLATE NOCASE, d.id`,
    match,
    dealPath,
  );
}

export function loanQuery(sight: Sight, query: string): Query {
  const clause = { sql: '', params: [likePattern(query.toLowerCase())] };
  return simple(
    `SELECT l.id, l.loan_number AS title, l.status AS detail FROM loans l
     WHERE lower(l.loan_number) ${LIKE} AND ${visibleSql(sight, 'loans', 'l')}
     ORDER BY l.loan_number, l.id`,
    clause,
    loanPath,
  );
}

export function referralQuery(query: string): Query {
  const match = wordMatch('name', query);
  return simple(
    `SELECT id, name AS title, kind AS detail FROM referral_sources
     WHERE ${match.sql} ORDER BY name COLLATE NOCASE, id`,
    match,
    referralSourcePath,
  );
}

const KIND_LABELS: Record<string, string> = {
  call: 'Call',
  meeting: 'Meeting',
  note: 'Note',
  email: 'Email',
};
const SNIPPET_SIDE = 50;

/** The stretch of a note around the first searched word, cut to a short line. */
export function snippetOf(body: string, query: string): string {
  const flat = body.replace(/\s+/g, ' ').trim();
  const lower = flat.toLowerCase();
  const at = wordsOf(query)
    .map((word) => lower.indexOf(word))
    .filter((index) => index >= 0)
    .sort((first, second) => first - second)[0];
  const start = Math.max(0, (at ?? 0) - SNIPPET_SIDE);
  const end = Math.min(flat.length, (at ?? 0) + SNIPPET_SIDE * 2);
  return `${start > 0 ? '...' : ''}${flat.slice(start, end)}${end < flat.length ? '...' : ''}`;
}

function linkTarget(sight: Sight, column: string, table: string | null): string {
  const seen = table
    ? `AND EXISTS (SELECT 1 FROM ${table} seen WHERE seen.id = l.${column}
         AND ${visibleSql(sight, table, 'seen')})`
    : '';
  return `(SELECT l.${column} FROM activity_links l WHERE l.activity_id = a.id
     AND l.${column} IS NOT NULL AND ${visibleSql(sight, 'activity_links', 'l')} ${seen}
     LIMIT 1) AS ${column}`;
}

function noteHref(row: Row): string {
  if (row.deal_id) {
    return dealPath(row.deal_id);
  }
  if (row.loan_id) {
    return loanPath(row.loan_id);
  }
  return row.company_id ? companyPath(row.company_id) : contactPath(text(row.contact_id));
}

/** Notes, calls, meetings and logged email the viewer can see, found by what they say. */
export function noteQuery(sight: Sight, query: string): Query {
  const match = wordMatch("coalesce(a.subject, '') || ' ' || coalesce(a.body, '')", query);
  const targets = [
    linkTarget(sight, 'deal_id', 'deals'),
    linkTarget(sight, 'loan_id', 'loans'),
    linkTarget(sight, 'company_id', null),
    linkTarget(sight, 'contact_id', null),
  ].join(', ');
  return {
    sql: `SELECT * FROM (
            SELECT a.id, a.kind, a.occurred_at, a.subject, a.body, ${targets}
            FROM activities a
            WHERE a.hidden_at IS NULL AND ${visibleSql(sight, 'activities', 'a')} AND ${match.sql})
          WHERE coalesce(deal_id, loan_id, company_id, contact_id) IS NOT NULL
          ORDER BY occurred_at DESC, id`,
    params: match.params,
    hit: (row) => {
      const kind = KIND_LABELS[text(row.kind)] ?? 'Note';
      const content = `${text(row.subject)} ${text(row.body)}`.trim();
      return {
        href: noteHref(row),
        title: `${kind}, ${dateText(configuredDateOf(text(row.occurred_at)))}`,
        detail: snippetOf(content, query),
      };
    },
  };
}
