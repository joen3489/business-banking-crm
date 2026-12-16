import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { visibleSql } from '../../auth/scope.ts';
import { sightOf } from '../../auth/sight.ts';
import type { Sight } from '../../auth/sight.ts';
import { addDays, listKeyDates } from '../../domain/key-dates.ts';
import type { KeyDate } from '../../domain/key-dates.ts';
import { mondayOf } from '../../domain/forecast.ts';
import { formatTileDollars } from '../../money.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath } from '../paths.ts';
import { KIND_LABELS, keyDateWhen } from './key-dates.ts';
import { card, pill } from './layout-widgets.ts';
import type { StatTile } from './layout-widgets.ts';
import { emptyRow, longDate } from './record-layout.ts';
import { openDealTotals, wonThisMonth } from './today-deals.ts';

function activitiesThisWeek(db: DatabaseSync, sight: Sight, kind: string, today: string): number {
  const monday = mondayOf(today);
  const row = db
    .prepare(
      `SELECT count(*) AS n FROM activities a
       WHERE ${visibleSql(sight, 'activities', 'a')} AND a.hidden_at IS NULL AND a.kind = ?
         AND substr(a.occurred_at, 1, 10) >= ? AND substr(a.occurred_at, 1, 10) < ?`,
    )
    .get(kind, monday, addDays(monday, 7)) as { n: number };
  return row.n;
}

export const WEIGHTED_HINT = 'Amount × chance to close';

export type TeamTiles = { open: StatTile; weighted: StatTile; won: StatTile; activity: StatTile[] };

/**
 * The team's figures: every open deal the viewer can see (the population of the Team pipeline
 * card, including unassigned deals), and calls and meetings logged this week on work they can see.
 */
export function teamTiles(db: DatabaseSync, actor: Actor, today: string): TeamTiles {
  const sight = sightOf(db, actor);
  const open = openDealTotals(db, sight);
  const won = wonThisMonth(db, sight, null, today);
  const logged = 'Logged since Monday on work you can see.';
  return {
    open: {
      label: 'Open deals',
      value: open.count,
      note: formatTileDollars(open.amount),
      hint: 'Open deals on the work you can see, unassigned ones included.',
      href: '/deals',
    },
    weighted: {
      label: 'Weighted pipeline',
      value: formatTileDollars(open.weighted),
      hint: WEIGHTED_HINT,
    },
    won: {
      label: 'Won this month',
      value: won.count,
      note: `${formatTileDollars(won.amount)} closed`,
      hint: 'Deals marked won this month, at the amount they closed for.',
    },
    activity: [
      {
        label: 'Calls this week',
        value: activitiesThisWeek(db, sight, 'call', today),
        hint: logged,
      },
      {
        label: 'Meetings this week',
        value: activitiesThisWeek(db, sight, 'meeting', today),
        hint: logged,
      },
    ],
  };
}

const TEAM_DATE_DAYS = 30;
const TEAM_DATE_LIMIT = 10;

/** The company the date is about, then what falls due (linked to the loan), when, and who answers for it. */
function teamKeyDateItem(date: KeyDate, today: string): SafeHtml {
  const tone = date.on < today ? 'bad' : 'neutral';
  const name = date.companyId
    ? html`<a class="attention-title" href="${companyPath(date.companyId)}">${date.title}</a>`
    : html`<a class="attention-title" href="${date.href}">${date.title}</a>`;
  const detail = date.loanId ? html`<a href="${date.href}">${date.detail}</a>` : date.detail;
  const owner = date.ownerId
    ? html`, <a href="/key-dates?owner=${encodeURIComponent(date.ownerId)}">${date.ownerName}</a>`
    : '';
  return html`<li>
    ${pill(keyDateWhen(date, today), tone)} ${pill(KIND_LABELS[date.kind])}
    <span class="attention-text"
      >${name}
      <div class="sub">${detail}, ${longDate(date.on)}${owner}</div></span
    >
  </li>`;
}

/** A manager's team view: everything overdue and the next 30 days for the work they can see, as /key-dates lists it. */
export function teamKeyDatesSection(db: DatabaseSync, actor: Actor, today: string): SafeHtml {
  const dates = listKeyDates(db, { sight: sightOf(db, actor), today, days: TEAM_DATE_DAYS });
  if (dates.length === 0) {
    return emptyRow('Team key dates: none overdue or in the next 30 days.');
  }
  const overdue = dates.filter((date) => date.on < today).length;
  const items = dates.slice(0, TEAM_DATE_LIMIT).map((date) => teamKeyDateItem(date, today));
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
