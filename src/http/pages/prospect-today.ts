import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { visibleSql } from '../../auth/scope.ts';
import { sightOf } from '../../auth/sight.ts';
import type { Sight } from '../../auth/sight.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { entryFilters, listEntries } from './prospect-data.ts';
import type { TodaySection } from './panels.ts';
import { card, pill } from './layout-widgets.ts';

type Measure = { label: string; query: string };

const DUE_TODAY = 'due=today';

const MEASURES: Measure[] = [
  { label: 'contacted this week', query: 'show=contacted-week' },
  { label: 'converted this month', query: 'show=converted-month' },
];

type ListCount = { listId: string; count: number };

type ActiveList = { id: string; name: string };

function activeLists(db: DatabaseSync, actor: Actor, sight: Sight): ActiveList[] {
  return db
    .prepare(
      `SELECT l.id, l.name FROM prospect_lists l
       WHERE l.owner_user_id = ? AND l.archived_at IS NULL AND ${visibleSql(sight, 'prospect_lists', 'l')}
       ORDER BY l.name COLLATE NOCASE, l.id`,
    )
    .all(actor.id) as ActiveList[];
}

function activeListIds(db: DatabaseSync, actor: Actor, sight: Sight): string[] {
  return activeLists(db, actor, sight).map((list) => list.id);
}

/** Entries matching the measure on each of the banker's lists; the same filters the link opens. */
function countsFor(
  db: DatabaseSync,
  listIds: string[],
  query: string,
  today: string,
  sight: Sight,
): ListCount[] {
  const filters = entryFilters(new URLSearchParams(query));
  return listIds.map((listId) => ({
    listId,
    count: listEntries(db, listId, filters, today, sight).length,
  }));
}

function measureText(measure: Measure, counts: ListCount[]): SafeHtml {
  const total = counts.reduce((sum, item) => sum + item.count, 0);
  const best = counts.reduce<ListCount | undefined>(
    (top, item) => (item.count > (top?.count ?? 0) ? item : top),
    undefined,
  );
  if (!best) {
    return html`${total} ${measure.label}`;
  }
  const href = `/prospecting/${encodeURIComponent(best.listId)}?${measure.query}`;
  return html`<a href="${href}">${total} ${measure.label}</a>`;
}

/** Prospect entries due for contact today, one row per list, right under Due today. */
export const prospectsDueSection: TodaySection = (db, actor, today) => {
  const sight = sightOf(db, actor);
  const lists = activeLists(db, actor, sight);
  const counts = countsFor(
    db,
    lists.map((list) => list.id),
    DUE_TODAY,
    today,
    sight,
  );
  const due = lists.flatMap((list, index) => {
    const count = counts[index]?.count ?? 0;
    return count > 0 ? [{ list, count }] : [];
  });
  if (due.length === 0) {
    return '';
  }
  const total = due.reduce((sum, item) => sum + item.count, 0);
  const rows = due.map(
    ({ list, count }) =>
      html`<li>
        ${pill('Prospects', 'warn')}
        <span class="attention-text"
          ><a
            class="attention-title"
            href="/prospecting/${encodeURIComponent(list.id)}?${DUE_TODAY}"
            >${count} to contact today</a
          >
          <div class="sub">${list.name}</div></span
        >
      </li>`,
  );
  return card(
    `Prospects to contact today (${total})`,
    html`<ul class="attention">
      ${rows}
    </ul>`,
  );
};

/** One quiet line on Today: the banker's prospect entries contacted this week and converted this month. */
export const prospectingTodaySection: TodaySection = (db, actor, today) => {
  const sight = sightOf(db, actor);
  const listIds = activeListIds(db, actor, sight);
  if (listIds.length === 0) {
    return '';
  }
  const parts = MEASURES.map((measure) =>
    measureText(measure, countsFor(db, listIds, measure.query, today, sight)),
  );
  return html`<p class="sub prospecting-today">Prospecting: ${parts[0]} &middot; ${parts[1]}</p>`;
};
