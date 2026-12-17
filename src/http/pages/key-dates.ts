import { rememberField } from '../list-defaults.ts';
import { currentPagePath } from '../form-state.ts';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { sightOf } from '../../auth/sight.ts';
import { KEY_DATE_WINDOWS, listKeyDates } from '../../domain/key-dates.ts';
import type { KeyDate, KeyDateKind } from '../../domain/key-dates.ts';
import { renewalText, renewalsOf } from '../../domain/renewals.ts';
import type { Renewal } from '../../domain/renewals.ts';
import { html, layout } from '../html.ts';
import { companyPath, dealPath } from '../paths.ts';
import type { SafeHtml } from '../html.ts';
import { listCard, pageHeader, pill } from './layout-widgets.ts';
import { foldCard } from './phone-fold.ts';
import { daysUntil, emptyRow, longDate } from './record-layout.ts';
import { filterActions, selectField, table } from './widgets.ts';
import type { Option } from './widgets.ts';
import { dateTag, overdueText } from './when.ts';

export const KIND_LABELS: Record<KeyDateKind, string> = {
  maturity: 'Maturity',
  review: 'Annual review',
  tickler: 'Tickler',
  company_review: 'Relationship review',
  anniversary: 'Anniversary',
};

const KIND_OPTIONS: Option[] = Object.entries(KIND_LABELS);

const TODAY_LIMIT = 10;

/** Two lines on the phone: the record and when, then the date and the buttons. */
const KEY_DATE_TABLE = { className: 'phone-rows key-date-rows' };
const TODAY_DAYS = 30;

/** "3 days overdue", "Today" or "In 12 days". */
export function keyDateWhen(date: KeyDate, today: string): string {
  const days = daysUntil(today, date.on);
  if (days < 0) {
    return overdueText(-days);
  }
  return days === 0 ? 'Today' : `In ${days} ${days === 1 ? 'day' : 'days'}`;
}

const WRITE_ROLES = ['admin', 'manager', 'banker'];

/** The task form, filled in for this date: its title, a due date that is not in the past, and its record. */
export function taskHref(date: KeyDate, today: string): string {
  const query = new URLSearchParams({
    title: `${date.detail}: ${date.title}`,
    dueOn: date.on < today ? today : date.on,
    originKeyDate: `${date.kind}:${date.on}`,
  });
  // Create task and Cancel bring the banker back to the list or record the date was on.
  const back = currentPagePath();
  if (back) {
    query.set('returnTo', back);
  }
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
  if (date.loanId) {
    query.set('renewsLoanId', date.loanId);
  }
  return `/deals/new?${query.toString()}`;
}

/** "Start renewal deal" on a maturity with no renewal, "Start review" on a relationship review. */
function startButton(date: KeyDate, renewal: Renewal | undefined): SafeHtml | '' {
  if (date.kind === 'company_review' && date.companyId) {
    return html` <a class="button small" href="${companyPath(date.companyId, '/review')}"
      >Start review</a
    >`;
  }
  return date.kind === 'maturity' && date.companyId && !renewal
    ? html` <a class="button small" href="${renewalHref(date)}">Start renewal deal</a>`
    : '';
}

function rowActions(date: KeyDate, today: string, renewal: Renewal | undefined): SafeHtml {
  const start = startButton(date, renewal);
  return html`<a class="button small" href="${taskHref(date, today)}">Create task</a>${start}`;
}

/** On a maturity: where its renewal stands, linked to the deal only when the viewer sees it. */
export function renewalLine(renewal: Renewal | undefined): SafeHtml {
  const text = renewalText(renewal);
  if (renewal && 'dealId' in renewal) {
    return html`<div class="sub"><a href="${dealPath(renewal.dealId)}">${text}</a></div>`;
  }
  return html`<div class="sub">${renewal ? text : pill(text, 'warn')}</div>`;
}

type RowOptions = { today: string; canWrite: boolean; renewals: Map<string, Renewal> };

function keyDateRow(date: KeyDate, options: RowOptions): SafeHtml {
  const { today, canWrite } = options;
  const overdue = date.on < today;
  const renewal = date.loanId ? options.renewals.get(date.loanId) : undefined;
  const status = date.kind === 'maturity' ? renewalLine(renewal) : '';
  return html`<tr>
    <td class="r-sub r-strong">${dateTag(date.on)}</td>
    <td class="r-end">${pill(keyDateWhen(date, today), overdue ? 'bad' : 'neutral')}</td>
    <td>${pill(KIND_LABELS[date.kind])}</td>
    <td class="r-title r-sub-below">
      <a href="${date.href}">${date.title}</a>
      <div class="sub">${date.detail}</div>
      ${status}
    </td>
    <td>${date.ownerName ?? ''}</td>
    ${canWrite ? html`<td class="actions r-act">${rowActions(date, today, renewal)}</td>` : ''}
  </tr>`;
}

/** `owner` is '' for everyone, 'mine', or the id of the person responsible. */
export type KeyDateQuery = { days: number; kind: KeyDateKind | ''; owner: string };

/** Reads the filters from a URL's query; unknown values fall back to 90 days, every kind, everyone. */
export function keyDateQuery(params: URLSearchParams): KeyDateQuery {
  const days = Number(params.get('days'));
  const kind = params.get('kind') ?? '';
  return {
    days: (KEY_DATE_WINDOWS as readonly number[]).includes(days) ? days : 90,
    kind: kind in KIND_LABELS ? (kind as KeyDateKind) : '',
    owner: params.get('owner') ?? '',
  };
}

/** Mine, plus the person a link from Today asked for. */
function ownerOptions(db: DatabaseSync, owner: string): Option[] {
  const named =
    owner && owner !== 'mine'
      ? (db.prepare('SELECT display_name FROM users WHERE id = ?').get(owner) as
          { display_name: string } | undefined)
      : undefined;
  return named
    ? [
        ['mine', 'Mine'],
        [owner, named.display_name],
      ]
    : [['mine', 'Mine']];
}

function filterForm(db: DatabaseSync, query: KeyDateQuery): SafeHtml {
  const windows: Option[] = KEY_DATE_WINDOWS.map((days) => [String(days), `Next ${days} days`]);
  const owners = ownerOptions(db, query.owner);
  return html`<form class="filters" method="get" action="/key-dates">
    ${rememberField} ${selectField('Window', 'days', windows, String(query.days))}
    ${selectField('Kind', 'kind', KIND_OPTIONS, query.kind, 'All kinds')}
    ${selectField('Responsible', 'owner', owners, query.owner, 'Everyone')} ${filterActions()}
  </form>`;
}

/** Upcoming key dates in the chosen window, with everything overdue first. */
export function keyDatesPage(
  db: DatabaseSync,
  actor: Actor,
  today: string,
  query: KeyDateQuery,
): SafeHtml {
  const sight = sightOf(db, actor);
  const dates = listKeyDates(db, {
    sight,
    today,
    days: query.days,
    kind: query.kind,
    mineId: query.owner === 'mine' ? actor.id : query.owner || undefined,
  });
  const maturing = dates.filter((date) => date.kind === 'maturity' && date.loanId);
  const renewals = renewalsOf(
    db,
    sight,
    maturing.map((date) => date.loanId ?? ''),
  );
  const options = { today, canWrite: WRITE_ROLES.includes(actor.role), renewals };
  const rows = dates.map((date) => keyDateRow(date, options));
  const canWrite = options.canWrite;
  const headers = ['Date', 'When', 'Kind', 'Record', 'Responsible'];
  const empty = 'No key dates in this window.';
  return layout(
    'Key dates',
    html`${pageHeader('Key dates', 'Loan maturities, annual reviews, ticklers, relationship reviews and membership anniversaries.')}
    ${listCard(table(canWrite ? [...headers, ''] : headers, rows, empty, [], [], KEY_DATE_TABLE), filterForm(db, query))}`,
  );
}

/** Today: the signed-in user's next 30 days, at most ten. The team view has its own section. */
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
  return foldCard(
    `Key dates (${dates.length})`,
    html`<ul class="attention">
        ${items}
      </ul>
      ${more}`,
  );
}
