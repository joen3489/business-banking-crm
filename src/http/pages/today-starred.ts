import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { starredRecords } from '../favorites.ts';
import type { RecentLink } from '../recents.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';

const TODAY_LIMIT = 8;

/** A list of record links with their kind, as the search page and Today draw them. */
export function recordLinkList(links: RecentLink[]): SafeHtml {
  return html`<ul class="search-hits">
    ${links.map(
      (item) =>
        html`<li>
          <a href="${item.href}">${item.title}</a> <span class="muted">${item.kind}</span>
        </li>`,
    )}
  </ul>`;
}

/**
 * "Starred (n)": the records this person starred, newest first, folded so it takes one line until
 * opened. Private to them; a record that left their sight is not listed.
 */
export function starredSection(db: DatabaseSync, actor: Actor): SafeHtml | '' {
  const links = starredRecords(db, actor);
  if (links.length === 0) {
    return '';
  }
  const more =
    links.length > TODAY_LIMIT
      ? html`<p><a href="/search">All ${links.length} starred records</a></p>`
      : '';
  return html`<details class="card today-starred">
    <summary><h2>Starred (${links.length})</h2></summary>
    <div class="card-body">${recordLinkList(links.slice(0, TODAY_LIMIT))}${more}</div>
  </details>`;
}
