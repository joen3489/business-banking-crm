import { rememberField } from '../list-defaults.ts';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { sightOf } from '../../auth/sight.ts';
import { KEY_DATE_WINDOWS, listKeyDates } from '../../domain/key-dates.ts';
import type { KeyDate, KeyDateKind } from '../../domain/key-dates.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { card, listCard, pageHeader, pill } from './layout-widgets.ts';
import { foldCard } from './phone-fold.ts';
import { MINE_VIEW, isManagerActor } from './today-scope.ts';
import type { TodayView } from './today-scope.ts';
import { daysUntil, emptyRow, longDate } from './record-layout.ts';
import { filterActions, selectField, table } from './widgets.ts';
import type { Option } from './widgets.ts';
import { dateTag } from './when.ts';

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

const WRITE_ROLES = ['admin', 'manager', 'banker'];

/** The task form, filled in for this date: its title, a due date that is not in the past, and its record. */
export function taskHref(date: KeyDate, today: string): string {
  const query = new URLSearchParams({
    title: `${date.detail}: ${date.title}`,
    dueOn: date.on < today ? today : date.on,
  });
  const links = { loanId: date.loanId, companyId: date.companyId, contactId: date.contactId };
  for (const [name, id] of Object.entries(links)) {
    if (id && (name !== 'companyId' || !date.loanId)) {
      query.set(name, id);
    }
  }
  return `/tasks/new?${query.toString()}`;
}

/** The new-deal form, filled in from a maturing loan: its borrower, product, balance and date. */
export function renewalHref(date: KeyDate): string {
  const query = new URLSearchParams({
    companyId: date.companyId ?? '',
    name: `Renewal: ${date.title}`,
    product: date.product ?? '',
    expectedCloseOn: date.on,
  });
  if (date.balanceCents !== null) {
    query.set('requestedAmountDollars', (date.balanceCents / 100).toFixed(2));
  }
  return `/deals/new?${query.toString()}`;
}

function rowActions(date: KeyDate, today: string): SafeHtml {
  const renewal =
    date.kind === 'maturity' && date.companyId
      ? html` <a class="button small" href="${renewalHref(date)}">Start renewal deal</a>`
      : '';
  return html`<a class="button small" href="${taskHref(date, today)}">Create task</a>${renewal}`;
}

function keyDateRow(date: KeyDate, today: string, canWrite: boolean): SafeHtml {
  const overdue = date.on < today;
  return html`<tr>
    <td>${dateTag(date.on)}</td>
    <td>${pill(whenText(date, today), overdue ? 'bad' : 'neutral')}</td>
    <td>${pill(KIND_LABELS[date.kind])}</td>
    <td>
      <a href="${date.href}">${date.title}</a>
      <div class="sub">${date.detail}</div>
    </td>
    <td>${date.ownerName ?? ''}</td>
    ${canWrite ? html`<td class="actions">${rowActions(date, today)}</td>` : ''}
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
  const canWrite = WRITE_ROLES.includes(actor.role);
  const rows = dates.map((date) => keyDateRow(date, today, canWrite));
  const headers = ['Date', 'When', 'Kind', 'Record', 'Responsible'];
  const empty = 'No key dates in this window.';
  return layout(
    'Key dates',
    html`${pageHeader('Key dates', 'Loan maturities, annual reviews and membership anniversaries.')}
    ${listCard(table(canWrite ? [...headers, ''] : headers, rows, empty), filterForm(query))}`,
  );
}

function teamKeyDateItem(date: KeyDate, today: string): SafeHtml {
  const tone = date.on < today ? 'bad' : 'neutral';
  const owner = date.ownerName ? `, ${date.ownerName}` : '';
  return html`<li>
    ${pill(whenText(date, today), tone)} ${pill(KIND_LABELS[date.kind])}
    <span class="attention-text"
      ><a class="attention-title" href="${date.href}">${date.title}</a>
      <div class="sub">${date.detail}, ${longDate(date.on)}${owner}</div></span
    >
  </li>`;
}

/** A manager's Today: everything overdue and the next 30 days for the work they can see, as /key-dates lists it. */
function teamKeyDatesSection(db: DatabaseSync, actor: Actor, today: string): SafeHtml {
  const dates = listKeyDates(db, { sight: sightOf(db, actor), today, days: TODAY_DAYS });
  if (dates.length === 0) {
    return emptyRow('Team key dates: none overdue or in the next 30 days.');
  }
  const overdue = dates.filter((date) => date.on < today).length;
  const items = dates.slice(0, TODAY_LIMIT).map((date) => teamKeyDateItem(date, today));
  const more = html`<p class="card-link"><a href="/key-dates">All key dates</a></p>`;
  const title = `Team key dates (${dates.length}${overdue ? `, ${overdue} overdue` : ''})`;
  return card(
    title,
    html`<ul class="attention">
        ${items}
      </ul>
      ${more}`,
  );
}

/** Today: the signed-in user's next 30 days, at most ten; a manager's team view adds what is overdue. */
export function keyDatesSection(
  db: DatabaseSync,
  actor: Actor,
  today: string,
  view: TodayView = MINE_VIEW,
): SafeHtml | '' {
  if (view.scope === 'team' && isManagerActor(actor)) {
    return teamKeyDatesSection(db, actor, today);
  }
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
  return foldCard(
    `Key dates (${dates.length})`,
    html`<ul class="attention">
        ${items}
      </ul>
      ${more}`,
  );
}
