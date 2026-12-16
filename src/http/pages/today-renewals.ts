import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { sightOf } from '../../auth/sight.ts';
import { listKeyDates } from '../../domain/key-dates.ts';
import type { KeyDate } from '../../domain/key-dates.ts';
import { renewalLookaheadDays, renewalsOf } from '../../domain/renewals.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { keyDateWhen, renewalHref } from './key-dates.ts';
import { pill } from './layout-widgets.ts';
import { foldCard } from './phone-fold.ts';
import { longDate } from './record-layout.ts';
import type { TodayView } from './today-scope.ts';

const LIMIT = 10;
const WRITE_ROLES = ['admin', 'manager', 'banker'];

/** Open loans maturing within the look-ahead window (or already past) that no deal renews. */
export function maturingWithoutRenewal(
  db: DatabaseSync,
  actor: Actor,
  today: string,
  mine: boolean,
): KeyDate[] {
  const sight = sightOf(db, actor);
  const dates = listKeyDates(db, {
    sight,
    today,
    days: renewalLookaheadDays(db),
    kind: 'maturity',
    mineId: mine ? actor.id : undefined,
  });
  const renewals = renewalsOf(
    db,
    sight,
    dates.map((date) => date.loanId ?? ''),
  );
  return dates.filter((date) => date.loanId && !renewals.has(date.loanId));
}

function item(date: KeyDate, today: string, canWrite: boolean): SafeHtml {
  const start =
    canWrite && date.companyId
      ? html` <a class="button small" href="${renewalHref(date)}">Start renewal deal</a>`
      : '';
  const owner = date.ownerName ? `, ${date.ownerName}` : '';
  return html`<li>
    ${pill(keyDateWhen(date, today), date.on < today ? 'bad' : 'warn')}
    <span class="attention-text"
      ><a class="attention-title" href="${date.href}">${date.title}</a>
      <div class="sub">${date.detail}, ${longDate(date.on)}${owner}</div></span
    >${start}
  </li>`;
}

/** Today: maturities with no renewal started, the viewer's own or (team view) the team's. */
export function renewalsDueSection(
  db: DatabaseSync,
  actor: Actor,
  today: string,
  view?: TodayView,
): SafeHtml | '' {
  const mine = view?.scope !== 'team';
  const dates = maturingWithoutRenewal(db, actor, today, mine);
  if (dates.length === 0) {
    return '';
  }
  const canWrite = WRITE_ROLES.includes(actor.role);
  const items = dates.slice(0, LIMIT).map((date) => item(date, today, canWrite));
  const link = `/key-dates?kind=maturity&days=180${mine ? '&owner=mine' : ''}`;
  return foldCard(
    `Maturing with no renewal started (${dates.length})`,
    html`<ul class="attention">
        ${items}
      </ul>
      <p class="card-link"><a href="${link}">All maturities</a></p>`,
  );
}
