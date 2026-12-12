import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { SIGHT_CHECKED, canSee, visibleSql } from '../../auth/scope.ts';
import { sightOf } from '../../auth/sight.ts';
import type { Sight } from '../../auth/sight.ts';
import { LINK_KINDS } from '../../commands/activities.ts';
import type { LinkKey } from '../../commands/activities.ts';
import { MANAGERS, WRITERS } from '../../commands/shared.ts';
import { whenTag } from './when.ts';
import { currentPagePath } from '../form-state.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { icon } from '../icons.ts';
import { CONTACT_DEALS_SQL, DEAL_CONTACTS_SQL, eventKey } from './deal-data.ts';
import type { HistoryRow } from './deal-data.ts';
import { SHOW_MODES, eventHtml, showChips, visibleDealEvents } from './timeline-history.ts';
import type { ShowMode } from './timeline-history.ts';
import { card, pill, words } from './layout-widgets.ts';
import { subline } from './record-layout.ts';
import type { RecordPanel } from './panels.ts';
import { logForms } from './timeline-forms.ts';
import { CANCELLED_COLUMN, isUpcomingMeeting, timelineList } from './calendar-timeline.ts';
import { eventPath } from '../paths.ts';
import { PATHS, linkedRecords } from './timeline-links.ts';
import type { LinkedRecord } from './timeline-links.ts';
import { emailControls } from './mail-message.ts';
import {
  CRM_SENT_COLUMN,
  IMPORTED_FROM,
  authorLabel,
  bodyBlock,
  sourceLabel,
} from './timeline-source.ts';

export type TimelineTarget = Partial<Record<LinkKey, string>>;
export type TimelineOptions = {
  actor: Actor;
  /** Cursor from the "older" link: `occurred_at|id` of the last activity shown. */
  before?: string | null;
  /** Managers only: show hidden activities instead of visible ones. */
  hidden?: boolean;
  /** Contact and deal timelines: activities, deal history, or both (default). */
  show?: ShowMode;
  limit?: number;
};

export type TimelineRow = {
  id: string;
  kind: string;
  occurred_at: string;
  subject: string | null;
  body: string | null;
  direction: string | null;
  call_outcome: string | null;
  duration_minutes: number | null;
  origin: string;
  hidden_at: string | null;
  hidden_reason: string | null;
  unit_id: string;
  created_by: string;
  author: string | null;
  cancelled: number;
  crm_sent: number;
  event_id: string | null;
  event_name: string | null;
};

const PAGE_SIZE = 50;
const KIND_ICONS: Record<string, string> = {
  call: 'people',
  meeting: 'calendar',
  note: 'file',
  email: 'mail',
};

export function activityPath(id: string, suffix = ''): string {
  return `/activities/${encodeURIComponent(id)}${suffix}`;
}

/** "Dec 12, 10:40 AM" from a stored timestamp (UTC), shown in the CRM's time zone. */
export function whenText(stamp: string): SafeHtml {
  return whenTag(stamp);
}

function scopeOf(target: TimelineTarget): { key: LinkKey; id: string } {
  const entry = LINK_KINDS.find(({ key }) => target[key]);
  if (!entry) {
    throw new Error('A timeline needs a company, contact, deal, loan or referral source');
  }
  return { key: entry.key, id: target[entry.key]! };
}

/**
 * The ids of the activities that reach a record's timeline, from the indexed activity_links lookups.
 * A company's timeline also holds its deals' activity and that of the contacts now at it. A
 * contact's holds the activity of the deals they are on; a deal's holds that of its contacts since
 * the deal was created. A referral source's holds the activity of the contact or company it is
 * linked to.
 */
function scopeSql(key: LinkKey, id: string): { sql: string; params: string[] } {
  const pick = (column: string, test: string) =>
    `SELECT activity_id FROM activity_links WHERE ${column} ${test}`;
  if (key === 'companyId') {
    return {
      sql: [
        pick('company_id', '= ?'),
        pick('deal_id', 'IN (SELECT id FROM deals WHERE company_id = ?)'),
        pick(
          'contact_id',
          'IN (SELECT contact_id FROM company_contacts WHERE company_id = ? AND ended_on IS NULL)',
        ),
      ].join(' UNION '),
      params: [id, id, id],
    };
  }
  if (key === 'contactId') {
    return {
      sql: [pick('contact_id', '= ?'), pick('deal_id', `IN (${CONTACT_DEALS_SQL})`)].join(
        ' UNION ',
      ),
      params: [id, id, id],
    };
  }
  if (key === 'dealId') {
    return {
      sql: [
        pick('deal_id', '= ?'),
        `SELECT l.activity_id FROM activity_links l JOIN activities c ON c.id = l.activity_id
         WHERE l.contact_id IN (${DEAL_CONTACTS_SQL})
           AND c.occurred_at >= (SELECT substr(created_at, 1, 10) FROM deals WHERE id = ?)`,
      ].join(' UNION '),
      params: [id, id, id, id],
    };
  }
  if (key === 'referralSourceId') {
    const linked = (column: string) =>
      pick(column, `= (SELECT ${column} FROM referral_sources WHERE id = ?)`);
    return {
      sql: [pick('referral_source_id', '= ?'), linked('contact_id'), linked('company_id')].join(
        ' UNION ',
      ),
      params: [id, id, id],
    };
  }
  const column = LINK_KINDS.find((entry) => entry.key === key)!.column;
  return { sql: pick(column, '= ?'), params: [id] };
}

function parseCursor(before: string | null | undefined): [string, string] | null {
  const [stamp, id] = (before ?? '').split('|');
  return stamp && id ? [stamp, id] : null;
}

function fetchRows(
  db: DatabaseSync,
  key: LinkKey,
  id: string,
  options: TimelineOptions,
): TimelineRow[] {
  const scope = scopeSql(key, id);
  const sight = sightOf(db, options.actor);
  const cursor = parseCursor(options.before);
  const showHidden = options.hidden === true && isManager(options.actor);
  const params: string[] = [...scope.params];
  let after = '';
  if (cursor) {
    after = 'AND (a.occurred_at < ? OR (a.occurred_at = ? AND a.id < ?))';
    params.push(cursor[0], cursor[0], cursor[1]);
  }
  const limit = (options.limit ?? PAGE_SIZE) + 1;
  const rows = db
    .prepare(
      `SELECT a.*, u.display_name AS author, ${CANCELLED_COLUMN}, ${CRM_SENT_COLUMN},
         (SELECT name FROM events WHERE id = a.event_id) AS event_name FROM (${scope.sql}) s
       JOIN activities a ON a.id = s.activity_id
       LEFT JOIN users u ON u.id = a.created_by
       WHERE a.hidden_at IS ${showHidden ? 'NOT NULL' : 'NULL'} ${after}
         AND ${visibleSql(sight, 'activities', 'a')}
       ORDER BY a.occurred_at DESC, a.id DESC LIMIT ${limit}`,
    )
    .all(...params) as TimelineRow[];
  // Hidden activity is a manager's to review, and only in the units they manage.
  return showHidden ? rows.filter((row) => managesUnit(sight, row.unit_id)) : rows;
}

function managesUnit(sight: Sight, unitId: string): boolean {
  return sight.manages === 'all' || sight.manages.includes(unitId);
}

function isManager(actor: Actor): boolean {
  return (MANAGERS as readonly string[]).includes(actor.role);
}

function metaText(row: TimelineRow): SafeHtml {
  const parts = [sourceLabel(row) ?? authorLabel(row)];
  if (row.direction) {
    parts.push(words(row.direction));
  }
  if (row.call_outcome) {
    parts.push(words(row.call_outcome));
  }
  if (row.duration_minutes !== null) {
    parts.push(`${row.duration_minutes} min`);
  }
  return html`${whenText(row.occurred_at)} · ${parts.join(' · ')}`;
}

/**
 * Deals a contact is on, or contacts on a deal: records whose activity reaches this timeline. The
 * ids are only matched against links already filtered by sight, so none of them is ever shown.
 */
function relatedIds(db: DatabaseSync, sight: Sight, key: LinkKey, id: string): Set<string> {
  if (key === 'referralSourceId') {
    const source = db
      .prepare('SELECT contact_id, company_id FROM referral_sources WHERE id = ?')
      .get(id) as { contact_id: string | null; company_id: string | null } | undefined;
    return new Set([source?.contact_id, source?.company_id].filter((value) => value) as string[]);
  }
  const sql: Partial<Record<LinkKey, string>> = {
    contactId: CONTACT_DEALS_SQL,
    dealId: DEAL_CONTACTS_SQL,
  };
  if (!sql[key] || (key === 'dealId' && !canSee(db, sight, 'deals', id))) {
    return new Set();
  }
  const rows = db.prepare(`${SIGHT_CHECKED} ${sql[key]}`).all(id, id) as { id: string }[];
  return new Set(rows.map((row) => row.id));
}

function eventLink(row: TimelineRow): SafeHtml | '' {
  return row.event_id
    ? html`<p class="muted">Event: <a href="${eventPath(row.event_id)}">${row.event_name}</a></p>`
    : '';
}

type ItemContext = { current: string; related: Set<string>; db: DatabaseSync; actor: Actor };

/** Small markers after the kind: imported history, hidden and cancelled entries. */
function flagPills(row: TimelineRow): SafeHtml {
  const imported = row.origin === 'import' ? pill(IMPORTED_FROM) : '';
  const hidden = row.hidden_at ? pill('Hidden', 'warn') : '';
  const cancelled = row.cancelled ? pill('Cancelled', 'warn') : '';
  return html`${imported} ${hidden} ${cancelled}`;
}

function itemHtml(row: TimelineRow, links: LinkedRecord[], context: ItemContext): SafeHtml {
  const direct = links.some((link) => link.recordId === context.current);
  const via = direct ? undefined : links.find((link) => context.related.has(link.recordId));
  const others = links.filter((link) => link.recordId !== context.current && link !== via);
  const linkList = others.map((link) => html`<a href="${link.path}">${link.label}</a> `);
  const directLink = links.find((link) => link.recordId === context.current);
  const controls = emailControls(context.db, context.actor, row, directLink?.linkId);
  const flags = flagPills(row);
  return html`<li class="${row.cancelled ? 'timeline-item timeline-cancelled' : 'timeline-item'}">
    <span class="timeline-icon">${icon(KIND_ICONS[row.kind] ?? 'file')}</span>
    <div class="timeline-main">
      <div class="timeline-head">
        <a class="record-identity" href="${activityPath(row.id)}"
          >${row.subject ?? words(row.kind)}</a
        >
        ${pill(words(row.kind))} ${flags}
        ${
          via
            ? html`<span class="timeline-via">via <a href="${via.path}">${via.name}</a></span>`
            : ''
        }
      </div>
      ${subline(metaText(row))} ${eventLink(row)} ${bodyBlock(row.body)} ${controls}
      ${others.length ? html`<div class="timeline-links">${linkList}</div>` : ''}
    </div>
  </li>`;
}

type Entry = { stamp: string; key: string; row?: TimelineRow; event?: HistoryRow };

function newestFirst(left: Entry, right: Entry): number {
  if (left.stamp !== right.stamp) {
    return left.stamp < right.stamp ? 1 : -1;
  }
  return left.key < right.key ? 1 : -1;
}

function filterLinks(base: string, showHidden: boolean): SafeHtml {
  return html`<p class="timeline-filter">
    <a href="${base}#timeline" aria-current="${showHidden ? 'false' : 'true'}">Visible</a>
    <a href="${base}?hidden=1#timeline" aria-current="${showHidden ? 'true' : 'false'}">Hidden</a>
  </p>`;
}

function olderLink(base: string, last: Entry, query: string): SafeHtml {
  const cursor = encodeURIComponent(`${last.stamp}|${last.key}`);
  return html`<p><a href="${base}?before=${cursor}${query}#timeline">Older</a></p>`;
}

function pageEntries(
  db: DatabaseSync,
  key: LinkKey,
  id: string,
  options: TimelineOptions,
  mode: ShowMode,
): Entry[] {
  const limit = options.limit ?? PAGE_SIZE;
  const entries: Entry[] = [];
  if (mode !== 'history') {
    for (const row of fetchRows(db, key, id, options)) {
      entries.push({ stamp: row.occurred_at, key: row.id, row });
    }
  }
  if (mode !== 'activities') {
    const scope = key === 'dealId' ? { deal: id } : { contact: id };
    const before = parseCursor(options.before);
    const sight = sightOf(db, options.actor);
    for (const event of visibleDealEvents(db, sight, scope, { before, limit: limit + 1 })) {
      entries.push({ stamp: event.at, key: eventKey(event.id), event });
    }
  }
  return entries.sort(newestFirst);
}

function viewOf(key: LinkKey, options: TimelineOptions) {
  const showHidden = options.hidden === true && isManager(options.actor);
  const hasHistory = (key === 'contactId' || key === 'dealId') && !showHidden;
  const mode: ShowMode = hasHistory ? (options.show ?? 'activities') : 'activities';
  return { showHidden, hasHistory, mode };
}

function entryItems(
  options: TimelineOptions,
  db: DatabaseSync,
  shown: Entry[],
  target: [LinkKey, string],
): SafeHtml[] {
  const [key, id] = target;
  const activityIds = shown.flatMap((entry) => (entry.row ? [entry.row.id] : []));
  const sight = sightOf(db, options.actor);
  const links = linkedRecords(db, sight, activityIds);
  const context = {
    current: id,
    related: relatedIds(db, sight, key, id),
    db,
    actor: options.actor,
  };
  return shown.map((entry) => {
    if (entry.event) {
      return eventHtml(entry.event, key === 'contactId', whenText(entry.event.at));
    }
    const own = links.filter((link) => link.activityId === entry.row!.id);
    return itemHtml(entry.row!, own, context);
  });
}

/**
 * The timeline card of a record: log buttons for writers, activities newest first (50 at a time),
 * and for managers a switch to the hidden ones. Contact and deal timelines also hold deal history
 * and the activity reached through their deals or contacts, with All / Activities / Deal history
 * chips.
 */
export function timelineCard(
  db: DatabaseSync,
  target: TimelineTarget,
  options: TimelineOptions,
): SafeHtml {
  const { key, id } = scopeOf(target);
  const base = PATHS[key](id);
  const view = viewOf(key, options);
  const limit = options.limit ?? PAGE_SIZE;
  const found = pageEntries(db, key, id, options, view.mode);
  const shown = found.slice(0, limit);
  const nowStamp = new Date().toISOString();
  const soon = (entry: Entry) => entry.row !== undefined && isUpcomingMeeting(entry.row, nowStamp);
  const upcoming = entryItems(options, db, shown.filter(soon).reverse(), [key, id]);
  const past = entryItems(
    options,
    db,
    shown.filter((entry) => !soon(entry)),
    [key, id],
  );
  const empty = view.showHidden ? 'No hidden activity.' : 'No activity yet.';
  const list = timelineList(upcoming, past, empty);
  const query = view.showHidden ? '&hidden=1' : `&show=${view.mode}`;
  const older = found.length > limit ? olderLink(base, shown[shown.length - 1]!, query) : '';
  const controls = [
    (WRITERS as readonly string[]).includes(options.actor.role)
      ? logForms(db, options.actor, key, id)
      : '',
    isManager(options.actor) ? filterLinks(base, view.showHidden) : '',
    view.hasHistory ? showChips(base, view.mode) : '',
  ];
  return card('Timeline', html`<div id="timeline">${controls} ${list} ${older}</div>`);
}

/** The cursor, hidden switch and filter of the page being drawn, read from its URL. */
function pageOptions(): { before: string | null; hidden: boolean; show: ShowMode } {
  const query = new URL(currentPagePath() ?? '/', 'http://local').searchParams;
  const show = SHOW_MODES.find((mode) => mode === query.get('show')) ?? 'activities';
  return { before: query.get('before'), hidden: query.get('hidden') === '1', show };
}

function panelFor(key: LinkKey): RecordPanel {
  return (db, actor, recordId) =>
    timelineCard(db, { [key]: recordId }, { actor, ...pageOptions() });
}

export const companyTimelinePanel = panelFor('companyId');
export const contactTimelinePanel = panelFor('contactId');
export const dealTimelinePanel = panelFor('dealId');
export const loanTimelinePanel = panelFor('loanId');
export const referralSourceTimelinePanel = panelFor('referralSourceId');
