import type { DatabaseSync } from 'node:sqlite';
import type { Sight } from '../../auth/sight.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { card, pageHeader } from './layout-widgets.ts';
import {
  companyQuery,
  contactQuery,
  dealQuery,
  loanQuery,
  memberQuery,
  noteQuery,
  referralQuery,
  eventQuery,
  taskQuery,
} from './search-queries.ts';
import type { Query, SearchHit } from './search-queries.ts';
import { suggestQuery } from './search-suggest.ts';

export const SEARCH_LIMIT = 15;
const JUMP_LABELS = ['Member numbers', 'Loans'];
const NOTES_LABEL = 'Notes and calls';

export type { SearchHit };
export type SearchGroup = { key: string; label: string; hits: SearchHit[]; total: number };

/** The most hits one type lists when it is opened with "show all". */
export const SHOW_ALL_LIMIT = 200;

function queries(sight: Sight, text: string): [string, Query][] {
  return [
    ['Companies', companyQuery(text)],
    ['People', contactQuery(text)],
    ['Member numbers', memberQuery(text)],
    ['Deals', dealQuery(sight, text)],
    ['Loans', loanQuery(sight, text)],
    ['Referral sources', referralQuery(text)],
    ['Tasks', taskQuery(sight, text)],
    ['Networking events', eventQuery(text)],
    [NOTES_LABEL, noteQuery(sight, text)],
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
        string | null
      >[];
      const count = db.prepare(`SELECT count(*) AS n FROM (${query.sql})`).get(...query.params);
      return { key: groupKey(label), label, hits: rows.map(query.hit), total: Number(count?.n) };
    })
    .filter((group) => group.hits.length > 0);
}

export function groupKey(label: string): string {
  return label.toLowerCase().replaceAll(' ', '-');
}

/** An exact member or loan number that is the only hit opens even when a note mentions it. */
function exactNumber(text: string, groups: SearchGroup[]): string | null {
  const found = groups.filter((group) => group.label !== NOTES_LABEL);
  const only = found.length === 1 ? found[0] : undefined;
  if (!only || only.hits.length !== 1 || !JUMP_LABELS.includes(only.label)) {
    return null;
  }
  const hit = only.hits[0];
  return hit && hit.title.toLowerCase() === text.toLowerCase() ? hit.href : null;
}

/** The record to open straight away: an exact number, or the one hit everything adds up to. */
export function directJump(text: string, groups: SearchGroup[]): string | null {
  const single = groups.length === 1 && groups[0]?.total === 1 ? groups[0].hits[0] : undefined;
  return exactNumber(text, groups) ?? single?.href ?? null;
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

/** For a search that found nothing: a corrected query that does find something, or null. */
export function didYouMean(db: DatabaseSync, sight: Sight, text: string): string | null {
  const suggestion = suggestQuery(db, sight, text);
  return suggestion && searchAll(db, sight, suggestion).length > 0 ? suggestion : null;
}

export function searchPage(
  text: string,
  groups: SearchGroup[],
  suggestion?: string | null,
): SafeHtml {
  let body: SafeHtml | SafeHtml[] = groups.map((group) => groupCard(group, text));
  if (!text) {
    body = html`<p>
      Type in the search box at the top. It finds companies, people, member numbers, deals, loans,
      referral sources, tasks, networking events, notes and calls.
    </p>`;
  } else if (groups.length === 0) {
    const guess = suggestion
      ? html`<p>
          Did you mean
          <a href="/search?${new URLSearchParams({ q: suggestion })}">${suggestion}</a>?
        </p>`
      : '';
    body = html`<p>No results for "${text}".</p>
      ${guess}`;
  }
  return layout('Search', html`${pageHeader('Search')}${body}`);
}
