import { visibleSql } from '../../auth/scope.ts';
import type { Sight } from '../../auth/sight.ts';
import { normalizeName, normalizePhone } from '../../domain/normalize.ts';
import {
  companyPath,
  contactPath,
  dealPath,
  eventPath,
  loanPath,
  referralSourcePath,
  taskPath,
} from '../paths.ts';
import { likePattern } from './filters.ts';
import { LIKE, wordMatch, wordsOf } from './search-match.ts';
import type { Clause } from './search-match.ts';
import { configuredDateOf } from '../../dates.ts';
import { dateText } from '../../domain/time-format.ts';
import { LIFECYCLE_STAGES, LOAN_STATUSES, labelOf } from '../../domain/vocab.ts';
import { formatCents, formatWholeDollars } from '../../money.ts';

export type SearchHit = { href: string; title: string; detail: string };
export type Row = Record<string, string | null>;
export type Query = { sql: string; params: string[]; hit: (row: Row) => SearchHit };

const text = (value: string | null | undefined): string => value ?? '';

/** The non-empty parts of a hit's context line, joined with a middle dot. */
export function contextLine(parts: (string | null | undefined)[]): string {
  return parts.filter(Boolean).join(' · ');
}

const placeOf = (row: Row) => [row.city, row.state].filter(Boolean).join(', ');

export function companyQuery(query: string): Query {
  const match = wordMatch("coalesce(legal_name, '') || ' ' || coalesce(dba_name, '')", query);
  const name = likePattern(normalizeName(query) || query.toLowerCase());
  return {
    sql: `SELECT id, legal_name AS title, dba_name, city, state, lifecycle,
            (SELECT display_name FROM users u WHERE u.id = companies.owner_id) AS owner
          FROM companies
          WHERE archived_at IS NULL AND (${match.sql} OR name_normalized ${LIKE})
          ORDER BY legal_name COLLATE NOCASE, id`,
    params: [...match.params, name],
    hit: (row) => ({
      href: companyPath(text(row.id)),
      title: text(row.title),
      detail: contextLine([
        row.dba_name,
        placeOf(row),
        row.lifecycle ? labelOf(LIFECYCLE_STAGES, row.lifecycle) : '',
        row.owner ? `Relationship manager: ${row.owner}` : '',
      ]),
    }),
  };
}

/** A person's name, and for a query of two words or more the companies they work at now. */
function contactText(query: string): string {
  if (wordsOf(query).length < 2) {
    return 't.display_name';
  }
  return `t.display_name || ' ' || coalesce((SELECT group_concat(c.legal_name, ' ')
    FROM company_contacts cc JOIN companies c ON c.id = cc.company_id
    WHERE cc.contact_id = t.id AND cc.ended_on IS NULL), '')`;
}

export function contactQuery(query: string): Query {
  const match = wordMatch(contactText(query), query);
  const email = likePattern(query.toLowerCase());
  const name = likePattern(normalizeName(query) || query.toLowerCase());
  const digits = normalizePhone(query);
  const phone = digits.length >= 3 ? likePattern(digits) : null;
  const phoneClause = phone
    ? `OR EXISTS (SELECT 1 FROM contact_methods m WHERE m.contact_id = t.id
         AND m.kind = 'phone' AND m.value_normalized ${LIKE})`
    : '';
  return {
    sql: `SELECT t.id, t.display_name AS title, t.title AS job,
            (SELECT c.legal_name FROM company_contacts cc JOIN companies c ON c.id = cc.company_id
             WHERE cc.contact_id = t.id AND cc.ended_on IS NULL AND c.archived_at IS NULL
             ORDER BY cc.started_on, cc.id LIMIT 1) AS company,
            (SELECT m.value FROM contact_methods m WHERE m.contact_id = t.id AND m.kind = 'phone'
             ORDER BY m.is_primary DESC, m.id LIMIT 1) AS phone
          FROM contacts t
          WHERE t.archived_at IS NULL
            AND (${match.sql} OR t.name_normalized ${LIKE}
              OR EXISTS (SELECT 1 FROM contact_methods m WHERE m.contact_id = t.id
                AND m.kind = 'email' AND m.value_normalized ${LIKE}) ${phoneClause})
          ORDER BY t.display_name COLLATE NOCASE, t.id`,
    params: [...match.params, name, email, ...(phone ? [phone] : [])],
    hit: (row) => ({
      href: contactPath(text(row.id)),
      title: text(row.title),
      detail: contextLine([
        row.job && row.company ? `${row.job} at ${row.company}` : (row.job ?? row.company),
        row.phone,
      ]),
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

const STATUS_WORDS: Record<string, string> = { won: 'Won', lost: 'Lost' };

function dealDetail(row: Row): string {
  const status = text(row.status);
  const won = status === 'won' ? row.closed_amount_cents : null;
  const shown = won ?? row.amount_cents ?? row.requested_amount_cents ?? null;
  return contextLine([
    row.company,
    STATUS_WORDS[status] ?? row.stage,
    shown === null ? '' : formatWholeDollars(Number(shown)),
    row.owner ? `Owner: ${row.owner}` : '',
  ]);
}

/** Deals by name, with company, stage, amount and owner; the viewer's sight applied. */
export function dealQuery(sight: Sight, query: string): Query {
  const match = wordMatch('d.name', query);
  return {
    sql: `SELECT d.id, d.name AS title, d.status, d.amount_cents, d.requested_amount_cents,
            d.closed_amount_cents, c.legal_name AS company, s.name AS stage,
            u.display_name AS owner
          FROM deals d LEFT JOIN companies c ON c.id = d.company_id
          LEFT JOIN pipeline_stages s ON s.id = d.stage_id
          LEFT JOIN users u ON u.id = d.owner_id
          WHERE ${match.sql} AND ${visibleSql(sight, 'deals', 'd')}
          ORDER BY d.name COLLATE NOCASE, d.id`,
    params: match.params,
    hit: (row) => ({
      href: dealPath(text(row.id)),
      title: text(row.title),
      detail: dealDetail(row),
    }),
  };
}

function loanDetail(row: Row): string {
  const balance = row.current_balance_cents ?? row.original_amount_cents;
  const status = text(row.status);
  return contextLine([
    row.borrower,
    balance === null ? '' : `Balance ${formatCents(Number(balance))}`,
    row.maturity_on ? `Matures ${dateText(row.maturity_on)}` : '',
    status === 'booked' ? '' : labelOf(LOAN_STATUSES, status),
  ]);
}

/** Loans by number, with borrower, balance and maturity; the viewer's sight applied. */
export function loanQuery(sight: Sight, query: string): Query {
  return {
    sql: `SELECT l.id, l.loan_number AS title, l.status, l.current_balance_cents,
            l.original_amount_cents, l.maturity_on, c.legal_name AS borrower
          FROM loans l LEFT JOIN companies c ON c.id = l.borrower_company_id
          WHERE lower(l.loan_number) ${LIKE} AND ${visibleSql(sight, 'loans', 'l')}
          ORDER BY l.loan_number, l.id`,
    params: [likePattern(query.toLowerCase())],
    hit: (row) => ({
      href: loanPath(text(row.id)),
      title: text(row.title),
      detail: loanDetail(row),
    }),
  };
}

/** What a task is for: a deal or loan the viewer can see, else its company, person or source. */
function taskLinkSql(sight: Sight): string {
  return `coalesce(
    (SELECT d.name FROM deals d WHERE d.id = t.deal_id AND ${visibleSql(sight, 'deals', 'd')}),
    (SELECT 'Loan ' || l.loan_number FROM loans l
     WHERE l.id = t.loan_id AND ${visibleSql(sight, 'loans', 'l')}),
    (SELECT legal_name FROM companies WHERE id = t.company_id),
    (SELECT display_name FROM contacts WHERE id = t.contact_id),
    (SELECT name FROM referral_sources WHERE id = t.referral_source_id)) AS linked`;
}

function taskDue(row: Row): string {
  if (row.status === 'done') {
    return 'Done';
  }
  return row.due_on ? `Due ${dateText(row.due_on)}` : 'No due date';
}

/** Tasks by title, the viewer's own sight applied; open ones first, soonest due first. */
export function taskQuery(sight: Sight, query: string): Query {
  const match = wordMatch('t.title', query);
  return {
    sql: `SELECT t.id, t.title, t.status, t.due_on, ${taskLinkSql(sight)} FROM tasks t
          WHERE ${match.sql} AND ${visibleSql(sight, 'tasks', 't')}
          ORDER BY t.status = 'done', t.due_on IS NULL, t.due_on, t.title COLLATE NOCASE, t.id`,
    params: match.params,
    hit: (row) => ({
      href: taskPath(text(row.id)),
      title: text(row.title),
      detail: contextLine([taskDue(row), row.linked ? `For ${row.linked}` : '']),
    }),
  };
}

/** Networking events by name or place. Events are shared, like companies and people. */
export function eventQuery(query: string): Query {
  const match = wordMatch("name || ' ' || coalesce(location, '')", query);
  return {
    sql: `SELECT id, name AS title, held_on, coalesce(location, '') AS location FROM events
          WHERE archived_at IS NULL AND ${match.sql} ORDER BY held_on DESC, id`,
    params: match.params,
    hit: (row) => ({
      href: eventPath(text(row.id)),
      title: text(row.title),
      detail: [dateText(row.held_on ?? null), text(row.location)].filter(Boolean).join(' · '),
    }),
  };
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
