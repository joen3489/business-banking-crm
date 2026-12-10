import { rememberField } from '../list-defaults.ts';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { sightOf } from '../../auth/sight.ts';
import { KEY_DATE_WINDOWS, listKeyDates } from '../../domain/key-dates.ts';
import type { KeyDate, KeyDateKind } from '../../domain/key-dates.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { card, listCard, pageHeader, pill } from './layout-widgets.ts';
import { daysUntil, emptyRow, longDate } from './record-layout.ts';
import { filterActions, selectField, table } from './widgets.ts';
import type { Option } from './widgets.ts';

const KIND_LABELS: Record<KeyDateKind, string> = {
  maturity: 'Maturity',
  review: 'Annual review',
  anniversary: 'Anniversary',
};

const KIND_OPTIONS: Option[] = Object.entries(KIND_LABELS);

const TODAY_LIMIT = 10;
const TODAY_DAYS = 30;

function whenText(date: KeyDate, today: string): string {
  const days = daysUntil(today, date.on);
  if (days < 0) {
    return `${-days} ${days === -1 ? 'day' : 'days'} overdue`;
  }
  return days === 0 ? 'Today' : `In ${days} ${days === 1 ? 'day' : 'days'}`;
}

function keyDateRow(date: KeyDate, today: string): SafeHtml {
  const overdue = date.on < today;
  return html`<tr>
    <td>${longDate(date.on)}</td>
    <td>${pill(whenText(date, today), overdue ? 'bad' : 'neutral')}</td>
    <td>${pill(KIND_LABELS[date.kind])}</td>
    <td>
      <a href="${date.href}">${date.title}</a>
      <div class="sub">${date.detail}</div>
    </td>
    <td>${date.ownerName ?? ''}</td>
  </tr>`;
}

export type KeyDateQuery = { days: number; kind: KeyDateKind | ''; mine: boolean };

/** Reads the filters from a URL's query; unknown values fall back to 90 days, every kind, everyone. */
export function keyDateQuery(params: URLSearchParams): KeyDateQuery {
  const days = Number(params.get('days'));
  const kind = params.get('kind') ?? '';
  return {
    days: (KEY_DATE_WINDOWS as readonly number[]).includes(days) ? days : 90,
    kind: kind in KIND_LABELS ? (kind as KeyDateKind) : '',
    mine: params.get('owner') === 'mine',
  };
}

function filterForm(query: KeyDateQuery): SafeHtml {
  const windows: Option[] = KEY_DATE_WINDOWS.map((days) => [String(days), `Next ${days} days`]);
  const owners: Option[] = [['mine', 'Mine']];
  return html`<form class="filters" method="get" action="/key-dates">
    ${rememberField} ${selectField('Window', 'days', windows, String(query.days))}
    ${selectField('Kind', 'kind', KIND_OPTIONS, query.kind, 'All kinds')}
    ${selectField('Responsible', 'owner', owners, query.mine ? 'mine' : '', 'Everyone')}
    ${filterActions()}
  </form>`;
}

/** Upcoming key dates in the chosen window, with everything overdue first. */
export function keyDatesPage(
  db: DatabaseSync,
  actor: Actor,
  today: string,
  query: KeyDateQuery,
): SafeHtml {
  const dates = listKeyDates(db, {
    sight: sightOf(db, actor),
    today,
    days: query.days,
    kind: query.kind,
    mineId: query.mine ? actor.id : undefined,
  });
  const rows = dates.map((date) => keyDateRow(date, today));
  const empty = 'No key dates in this window.';
  return layout(
    'Key dates',
    html`${pageHeader('Key dates', 'Loan maturities, annual reviews and membership anniversaries.')}
    ${listCard(table(['Date', 'When', 'Kind', 'Record', 'Responsible'], rows, empty), filterForm(query))}`,
  );
}

/** Today: the signed-in user's next 30 days, at most ten, linking to the full list. */
export function keyDatesSection(db: DatabaseSync, actor: Actor, today: string): SafeHtml | '' {
  const dates = listKeyDates(db, {
    sight: sightOf(db, actor),
    today,
    days: TODAY_DAYS,
    mineId: actor.id,
    upcomingOnly: true,
  });
  if (dates.length === 0) {
    return emptyRow('Key dates: none in the next 30 days.');
  }
  const items = dates.slice(0, TODAY_LIMIT).map(
    (date) =>
      html`<li>
        ${pill(KIND_LABELS[date.kind])}
        <span class="attention-text"
          ><a class="attention-title" href="${date.href}">${date.title}</a>
          <div class="sub">${date.detail}, ${longDate(date.on)}</div></span
        >
      </li>`,
  );
  const more = html`<p class="card-link"><a href="/key-dates?owner=mine">All key dates</a></p>`;
  return card(
    `Key dates (${dates.length})`,
    html`<ul class="attention">
        ${items}
      </ul>
      ${more}`,
  );
}
