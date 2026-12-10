import type { DatabaseSync } from 'node:sqlite';
import { visibleSql } from '../../auth/scope.ts';
import type { Sight } from '../../auth/sight.ts';
import { normalizeName, normalizePhone } from '../../domain/normalize.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath, contactPath, dealPath, loanPath, referralSourcePath } from '../paths.ts';
import { card, pageHeader } from './layout-widgets.ts';
import { likePattern } from './filters.ts';

export const SEARCH_LIMIT = 15;
const JUMP_LABELS = ['Member numbers', 'Loans'];

export type SearchHit = { href: string; title: string; detail: string };
export type SearchGroup = { key: string; label: string; hits: SearchHit[]; total: number };

/** The most hits one type lists when it is opened with "show all". */
export const SHOW_ALL_LIMIT = 200;

type Query = { sql: string; params: string[]; hit: (row: Record<string, string>) => SearchHit };

const LIKE = "LIKE ? ESCAPE '\\'";

function companyQuery(text: string): Query {
  const raw = likePattern(text.toLowerCase());
  const name = likePattern(normalizeName(text) || text.toLowerCase());
  return {
    sql: `SELECT id, legal_name AS title, coalesce(dba_name, '') AS detail FROM companies
          WHERE archived_at IS NULL
            AND (lower(legal_name) ${LIKE} OR lower(dba_name) ${LIKE} OR name_normalized ${LIKE})
          ORDER BY legal_name COLLATE NOCASE, id`,
    params: [raw, raw, name],
    hit: (row) => ({
      href: companyPath(row.id ?? ''),
      title: row.title ?? '',
      detail: row.detail ?? '',
    }),
  };
}

function contactQuery(text: string): Query {
  const digits = normalizePhone(text);
  const email = likePattern(text.toLowerCase());
  const name = likePattern(normalizeName(text) || text.toLowerCase());
  const phone = digits.length >= 3 ? likePattern(digits) : null;
  const phoneClause = phone
    ? `OR EXISTS (SELECT 1 FROM contact_methods m WHERE m.contact_id = t.id
         AND m.kind = 'phone' AND m.value_normalized ${LIKE})`
    : '';
  return {
    sql: `SELECT t.id, t.display_name AS title, coalesce(t.title, '') AS detail FROM contacts t
          WHERE t.archived_at IS NULL
            AND (lower(t.display_name) ${LIKE} OR t.name_normalized ${LIKE}
              OR EXISTS (SELECT 1 FROM contact_methods m WHERE m.contact_id = t.id
                AND m.kind = 'email' AND m.value_normalized ${LIKE}) ${phoneClause})
          ORDER BY t.display_name COLLATE NOCASE, t.id`,
    params: [email, name, email, ...(phone ? [phone] : [])],
    hit: (row) => ({
      href: contactPath(row.id ?? ''),
      title: row.title ?? '',
      detail: row.detail ?? '',
    }),
  };
}

function memberQuery(text: string): Query {
  return {
    sql: `SELECT m.id, m.member_number AS title, coalesce(c.legal_name, p.display_name) AS detail,
                 m.company_id, m.contact_id
          FROM memberships m LEFT JOIN companies c ON c.id = m.company_id
          LEFT JOIN contacts p ON p.id = m.contact_id
          WHERE m.member_number ${LIKE} ORDER BY m.member_number, m.id`,
    params: [likePattern(text)],
    hit: (row) => ({
      href: row.company_id ? companyPath(row.company_id) : contactPath(row.contact_id ?? ''),
      title: row.title ?? '',
      detail: row.detail ?? '',
    }),
  };
}

function simpleQuery(sql: string, text: string, path: (id: string) => string): Query {
  return {
    sql,
    params: [likePattern(text.toLowerCase())],
    hit: (row) => ({ href: path(row.id ?? ''), title: row.title ?? '', detail: row.detail ?? '' }),
  };
}

function queries(sight: Sight, text: string): [string, Query][] {
  return [
    ['Companies', companyQuery(text)],
    ['People', contactQuery(text)],
    ['Member numbers', memberQuery(text)],
    [
      'Deals',
      simpleQuery(
        `SELECT d.id, d.name AS title, d.status AS detail FROM deals d
         WHERE lower(d.name) ${LIKE} AND ${visibleSql(sight, 'deals', 'd')}
         ORDER BY d.name COLLATE NOCASE, d.id`,
        text,
        dealPath,
      ),
    ],
    [
      'Loans',
      simpleQuery(
        `SELECT l.id, l.loan_number AS title, l.status AS detail FROM loans l
         WHERE lower(l.loan_number) ${LIKE} AND ${visibleSql(sight, 'loans', 'l')}
         ORDER BY l.loan_number, l.id`,
        text,
        loanPath,
      ),
    ],
    [
      'Referral sources',
      simpleQuery(
        `SELECT id, name AS title, kind AS detail FROM referral_sources
         WHERE lower(name) ${LIKE} ORDER BY name COLLATE NOCASE, id`,
        text,
        referralSourcePath,
      ),
    ],
  ];
}

/** Every type's first hits with its full count; `only` (a group key) lists that type's hits in full. */
export function searchAll(
  db: DatabaseSync,
  sight: Sight,
  text: string,
  only?: string,
): SearchGroup[] {
  return queries(sight, text)
    .filter(([label]) => !only || groupKey(label) === only)
    .map(([label, query]) => {
      const limit = only ? SHOW_ALL_LIMIT : SEARCH_LIMIT;
      const rows = db.prepare(`${query.sql} LIMIT ${limit}`).all(...query.params) as Record<
        string,
        string
      >[];
      const count = db.prepare(`SELECT count(*) AS n FROM (${query.sql})`).get(...query.params);
      return { key: groupKey(label), label, hits: rows.map(query.hit), total: Number(count?.n) };
    })
    .filter((group) => group.hits.length > 0);
}

export function groupKey(label: string): string {
  return label.toLowerCase().replaceAll(' ', '-');
}

/** The record to open straight away: an exact member or loan number that is the only hit. */
export function directJump(text: string, groups: SearchGroup[]): string | null {
  const only = groups.length === 1 ? groups[0] : undefined;
  if (!only || only.hits.length !== 1 || !JUMP_LABELS.includes(only.label)) {
    return null;
  }
  const hit = only.hits[0];
  return hit && hit.title.toLowerCase() === text.toLowerCase() ? hit.href : null;
}

function groupCard(group: SearchGroup, text: string): SafeHtml {
  const items = group.hits.map(
    (hit) =>
      html`<li>
        <a href="${hit.href}">${hit.title}</a>
        ${hit.detail ? html`<span class="muted">${hit.detail}</span>` : ''}
      </li>`,
  );
  const more =
    group.total > group.hits.length
      ? html`<p>
          <a href="/search?${new URLSearchParams({ q: text, type: group.key })}"
            >Show all ${group.total}</a
          >
        </p>`
      : '';
  return card(
    `${group.label} (${group.total})`,
    html`<ul>
        ${items}
      </ul>
      ${more}`,
  );
}

export function searchPage(text: string, groups: SearchGroup[]): SafeHtml {
  const form = html`<form class="filters" method="get" action="/search">
    <label
      >Search
      <input type="search" name="q" value="${text}" />
    </label>
    <button type="submit">Search</button>
  </form>`;
  let body: SafeHtml | SafeHtml[] = groups.map((group) => groupCard(group, text));
  if (!text) {
    body = html`<p>
      Search companies, people, member numbers, deals, loans and referral sources.
    </p>`;
  } else if (groups.length === 0) {
    body = html`<p>No results for "${text}".</p>`;
  }
  return layout('Search', html`${pageHeader('Search')}${form}${body}`);
}
