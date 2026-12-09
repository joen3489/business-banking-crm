import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { LINK_KINDS } from '../../commands/activities.ts';
import type { LinkKey } from '../../commands/activities.ts';
import { MANAGERS, WRITERS } from '../../commands/shared.ts';
import { currentPagePath } from '../form-state.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { icon } from '../icons.ts';
import { companyPath, contactPath, dealPath, loanPath } from '../paths.ts';
import { card, pill, words } from './layout-widgets.ts';
import { subline } from './record-layout.ts';
import type { RecordPanel } from './panels.ts';
import { logForms } from './timeline-forms.ts';

export type TimelineTarget = Partial<Record<LinkKey, string>>;
export type TimelineOptions = {
  actor: Actor;
  /** Cursor from the "older" link: `occurred_at|id` of the last activity shown. */
  before?: string | null;
  /** Managers only: show hidden activities instead of visible ones. */
  hidden?: boolean;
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
  created_by: string;
  author: string | null;
};

export type LinkedRecord = {
  linkId: string;
  activityId: string;
  key: LinkKey;
  recordId: string;
  label: string;
  path: string;
  source: string;
};

const PAGE_SIZE = 50;
const EXCERPT_LENGTH = 240;
const KIND_ICONS: Record<string, string> = {
  call: 'people',
  meeting: 'calendar',
  note: 'file',
  email: 'mail',
};
const PATHS: Record<LinkKey, (id: string) => string> = {
  companyId: companyPath,
  contactId: contactPath,
  dealId: dealPath,
  loanId: loanPath,
};

export function activityPath(id: string, suffix = ''): string {
  return `/activities/${encodeURIComponent(id)}${suffix}`;
}

/** "2026-12-09 14:30" from a stored timestamp (UTC). */
export function whenText(stamp: string): string {
  return stamp.slice(0, 16).replace('T', ' ');
}

function scopeOf(target: TimelineTarget): { key: LinkKey; id: string } {
  const entry = LINK_KINDS.find(({ key }) => target[key]);
  if (!entry) {
    throw new Error('A timeline needs a company, contact, deal or loan');
  }
  return { key: entry.key, id: target[entry.key]! };
}

/** A company's timeline also holds its deals' activity and that of the contacts now at it. */
function scopeSql(key: LinkKey, id: string): { sql: string; params: string[] } {
  if (key === 'companyId') {
    return {
      sql: `l.company_id = ?
        OR l.deal_id IN (SELECT id FROM deals WHERE company_id = ?)
        OR l.contact_id IN (
          SELECT contact_id FROM company_contacts WHERE company_id = ? AND ended_on IS NULL)`,
      params: [id, id, id],
    };
  }
  const column = LINK_KINDS.find((entry) => entry.key === key)!.column;
  return { sql: `l.${column} = ?`, params: [id] };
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
  const cursor = parseCursor(options.before);
  const showHidden = options.hidden === true && isManager(options.actor);
  const params: string[] = [...scope.params];
  let after = '';
  if (cursor) {
    after = 'AND (a.occurred_at < ? OR (a.occurred_at = ? AND a.id < ?))';
    params.push(cursor[0], cursor[0], cursor[1]);
  }
  const limit = (options.limit ?? PAGE_SIZE) + 1;
  return db
    .prepare(
      `SELECT a.*, u.display_name AS author FROM activities a
       LEFT JOIN users u ON u.id = a.created_by
       WHERE EXISTS (SELECT 1 FROM activity_links l WHERE l.activity_id = a.id AND (${scope.sql}))
         AND a.hidden_at IS ${showHidden ? 'NOT NULL' : 'NULL'} ${after}
       ORDER BY a.occurred_at DESC, a.id DESC LIMIT ${limit}`,
    )
    .all(...params) as TimelineRow[];
}

function isManager(actor: Actor): boolean {
  return (MANAGERS as readonly string[]).includes(actor.role);
}

/** The records each activity is linked to, in the order they were linked. */
export function linkedRecords(db: DatabaseSync, activityIds: string[]): LinkedRecord[] {
  if (!activityIds.length) {
    return [];
  }
  const marks = activityIds.map(() => '?').join(', ');
  const rows = db
    .prepare(
      `SELECT l.id, l.activity_id, l.company_id, l.contact_id, l.deal_id, l.loan_id, l.link_source,
              c.legal_name, p.display_name, d.name AS deal_name, n.loan_number
       FROM activity_links l
       LEFT JOIN companies c ON c.id = l.company_id
       LEFT JOIN contacts p ON p.id = l.contact_id
       LEFT JOIN deals d ON d.id = l.deal_id
       LEFT JOIN loans n ON n.id = l.loan_id
       WHERE l.activity_id IN (${marks}) ORDER BY l.rowid`,
    )
    .all(...activityIds) as Record<string, string | null>[];
  return rows.map((row) => {
    const entry = LINK_KINDS.find(({ column }) => row[column])!;
    const names = [row.legal_name, row.display_name, row.deal_name, row.loan_number];
    const name = names.find(Boolean) ?? entry.label;
    const recordId = row[entry.column]!;
    return {
      linkId: row.id!,
      activityId: row.activity_id!,
      key: entry.key,
      recordId,
      label: `${entry.label}: ${name}`,
      path: PATHS[entry.key](recordId),
      source: row.link_source!,
    };
  });
}

function bodyBlock(body: string | null): SafeHtml | '' {
  if (!body) {
    return '';
  }
  if (body.length <= EXCERPT_LENGTH) {
    return html`<p class="timeline-body">${body}</p>`;
  }
  return html`<p class="timeline-body">${body.slice(0, EXCERPT_LENGTH)}…</p>
    <details class="timeline-more">
      <summary>more</summary>
      <p class="timeline-body">${body}</p>
    </details>`;
}

function metaText(row: TimelineRow): string {
  const system = row.origin === 'outlook' ? 'Logged from Outlook' : row.created_by;
  const parts = [whenText(row.occurred_at), row.author ?? system];
  if (row.direction) {
    parts.push(words(row.direction));
  }
  if (row.call_outcome) {
    parts.push(words(row.call_outcome));
  }
  if (row.duration_minutes !== null) {
    parts.push(`${row.duration_minutes} min`);
  }
  return parts.join(' · ');
}

function itemHtml(row: TimelineRow, links: LinkedRecord[], current: string): SafeHtml {
  const others = links.filter((link) => link.recordId !== current);
  const linkList = others.map((link) => html`<a href="${link.path}">${link.label}</a> `);
  const hidden = row.hidden_at ? pill('Hidden', 'warn') : '';
  return html`<li class="timeline-item">
    <span class="timeline-icon">${icon(KIND_ICONS[row.kind] ?? 'file')}</span>
    <div class="timeline-main">
      <div class="timeline-head">
        <a class="record-identity" href="${activityPath(row.id)}"
          >${row.subject ?? words(row.kind)}</a
        >
        ${pill(words(row.kind))} ${hidden}
      </div>
      ${subline(metaText(row))} ${bodyBlock(row.body)}
      ${others.length ? html`<div class="timeline-links">${linkList}</div>` : ''}
    </div>
  </li>`;
}

function filterLinks(base: string, showHidden: boolean): SafeHtml {
  return html`<p class="timeline-filter">
    <a href="${base}#timeline" aria-current="${showHidden ? 'false' : 'true'}">Visible</a>
    <a href="${base}?hidden=1#timeline" aria-current="${showHidden ? 'true' : 'false'}">Hidden</a>
  </p>`;
}

function olderLink(base: string, last: TimelineRow, showHidden: boolean): SafeHtml {
  const cursor = encodeURIComponent(`${last.occurred_at}|${last.id}`);
  const extra = showHidden ? '&hidden=1' : '';
  return html`<p><a href="${base}?before=${cursor}${extra}#timeline">Older</a></p>`;
}

/**
 * The timeline card of a record: log forms for writers, activities newest first (50 at a time),
 * and for managers a switch to the hidden ones.
 */
export function timelineCard(
  db: DatabaseSync,
  target: TimelineTarget,
  options: TimelineOptions,
): SafeHtml {
  const { key, id } = scopeOf(target);
  const base = PATHS[key](id);
  const showHidden = options.hidden === true && isManager(options.actor);
  const limit = options.limit ?? PAGE_SIZE;
  const found = fetchRows(db, key, id, options);
  const rows = found.slice(0, limit);
  const links = linkedRecords(
    db,
    rows.map((row) => row.id),
  );
  const items = rows.map((row) =>
    itemHtml(
      row,
      links.filter((link) => link.activityId === row.id),
      id,
    ),
  );
  const canLog = (WRITERS as readonly string[]).includes(options.actor.role);
  const empty = showHidden ? 'No hidden activity.' : 'No activity yet.';
  const body = html`<div id="timeline">
    ${canLog ? logForms(key, id) : ''}
    ${isManager(options.actor) ? filterLinks(base, showHidden) : ''}
    ${
      items.length
        ? html`<ol class="timeline">
            ${items}
          </ol>`
        : html`<p class="muted">${empty}</p>`
    }
    ${found.length > limit ? olderLink(base, rows[rows.length - 1]!, showHidden) : ''}
  </div>`;
  return card('Timeline', body);
}

/** The cursor and hidden switch of the page being drawn, read from its URL. */
function pageOptions(): { before: string | null; hidden: boolean } {
  const query = new URL(currentPagePath() ?? '/', 'http://local').searchParams;
  return { before: query.get('before'), hidden: query.get('hidden') === '1' };
}

function panelFor(key: LinkKey): RecordPanel {
  return (db, actor, recordId) =>
    timelineCard(db, { [key]: recordId }, { actor, ...pageOptions() });
}

export const companyTimelinePanel = panelFor('companyId');
export const contactTimelinePanel = panelFor('contactId');
export const dealTimelinePanel = panelFor('dealId');
export const loanTimelinePanel = panelFor('loanId');
