import { recordLinkList } from './today-starred.ts';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import type { Sight } from '../../auth/sight.ts';
import type { RecentLink } from '../recents.ts';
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
import { goToHits, prospectListQuery, savedHits, vendorQuery } from './search-more.ts';
import { suggestQuery } from './search-suggest.ts';

export const SEARCH_LIMIT = 15;
const JUMP_LABELS = ['Member numbers', 'Loans'];
const NOTES_LABEL = 'Notes and calls';

export type { SearchHit };
export type SearchGroup = { key: string; label: string; hits: SearchHit[]; total: number };

/** The most hits one type lists when it is opened with "show all". */
export const SHOW_ALL_LIMIT = 200;

/** Each type's label; the key in `?type=` stays as it was when a label is renamed. */
const KEYS: Record<string, string> = { Contacts: 'people', Events: 'networking-events' };

function queries(sight: Sight, text: string): [string, Query][] {
  return [
    ['Companies', companyQuery(text)],
    ['Contacts', contactQuery(text)],
    ['Member numbers', memberQuery(text)],
    ['Deals', dealQuery(sight, text)],
    ['Loans', loanQuery(sight, text)],
    ['Prospecting lists', prospectListQuery(sight, text)],
    ['Referral sources', referralQuery(text)],
    ['Vendors', vendorQuery(text)],
    ['Tasks', taskQuery(sight, text)],
    ['Events', eventQuery(text)],
    [NOTES_LABEL, noteQuery(sight, text)],
  ];
}

const GO_TO = 'Go to';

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
  return KEYS[label] ?? label.toLowerCase().replaceAll(' ', '-');
}

/** Pages, reports, saved reports and dashboards by name first, then the records; `only` narrows to one group. */
export function searchEverything(
  db: DatabaseSync,
  actor: Actor,
  sight: Sight,
  text: string,
  only?: string,
): SearchGroup[] {
  const pages =
    only && only !== groupKey(GO_TO)
      ? []
      : [...goToHits(actor.role, text), ...savedHits(db, actor, text)];
  const goTo = { key: groupKey(GO_TO), label: GO_TO, hits: pages, total: pages.length };
  const records = only === goTo.key ? [] : searchAll(db, sight, text, only);
  return pages.length > 0 ? [goTo, ...records] : records;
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
      html`<li class="search-hit">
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
    html`<ul class="search-hits">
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

/** What the search page knows about the viewer: where they were, and whether they may create. */
export type SearchContext = { recents: RecentLink[]; canCreate: boolean; starred?: RecentLink[] };

const ADVICE = html`<p>
  Check the spelling, or try a member number, loan number, phone or email. You only see records your
  team can see.
</p>`;

/** New company and New contact links that carry the query, so the form opens filled in. */
function createLinks(text: string): SafeHtml {
  const words = text.split(/\s+/);
  const email = text.includes('@') ? { email: text } : null;
  const person = email ?? { firstName: words[0] ?? '', lastName: words.slice(1).join(' ') };
  return html`<p class="actions">
    <a class="button secondary" href="/companies/new?${new URLSearchParams({ legalName: text })}"
      >New company "${text}"</a
    >
    <a class="button secondary" href="/contacts/new?${new URLSearchParams(person)}"
      >New contact "${text}"</a
    >
  </p>`;
}

/** Shortcuts for an empty search: the records this person starred, then the records opened last. */
function startCards(context: SearchContext): SafeHtml[] {
  const groups = [
    { label: 'Starred', links: context.starred ?? [] },
    { label: 'Recent', links: context.recents },
  ].filter((group) => group.links.length > 0);
  return groups.map((group) => card(group.label, recordLinkList(group.links)));
}

function noResults(text: string, suggestion: string | null, context: SearchContext): SafeHtml {
  const guess = suggestion
    ? html`<p>
        Did you mean
        <a href="/search?${new URLSearchParams({ q: suggestion })}">${suggestion}</a>?
      </p>`
    : '';
  return html`<p>No results for "${text}".</p>
    ${guess}${ADVICE}${context.canCreate ? createLinks(text) : ''}`;
}

export function searchPage(
  text: string,
  groups: SearchGroup[],
  suggestion: string | null = null,
  context: SearchContext = { recents: [], canCreate: false },
): SafeHtml {
  let body: SafeHtml | SafeHtml[] = groups.map((group) => groupCard(group, text));
  if (!text) {
    body = html`${startCards(context)}
      <p>
        Type in the search box at the top, or press Alt+S. It finds pages, reports, saved reports
        and dashboards by name, companies, contacts, member numbers, deals, loans, prospecting
        lists, referral sources, vendors, tasks, events, notes and calls.
      </p>`;
  } else if (groups.length === 0) {
    body = noResults(text, suggestion, context);
  }
  return layout('Search', html`${pageHeader('Search')}${body}`);
}
