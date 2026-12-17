import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { visibleSql } from '../../auth/scope.ts';
import { sightOf } from '../../auth/sight.ts';
import type { Sight } from '../../auth/sight.ts';
import { AppError } from '../../errors.ts';
import { cardActionLabel } from '../card-wording.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath, contactPath, eventPath, taskPath } from '../paths.ts';
import { dealsSince, dealsSinceCell } from './event-deals.ts';
import { addDetails, breadcrumb, longDate, recordTitle } from './record-layout.ts';
import { card, listCard, pageHeader, pill } from './layout-widgets.ts';
import { dateField, postForm, table, textField } from './widgets.ts';
import { dateTag } from './when.ts';

export type EventRow = {
  id: string;
  name: string;
  held_on: string;
  location: string | null;
  archived_at: string | null;
  version: number;
};

const WRITE_ROLES = ['admin', 'manager', 'banker'];

/** How many people the viewer met at each event: only meetings the viewer's teams may see count. */
function peopleCount(sight: Sight): string {
  return `(SELECT count(DISTINCT l.contact_id) FROM activities a
    JOIN activity_links l ON l.activity_id = a.id AND l.contact_id IS NOT NULL
    WHERE a.event_id = e.id AND a.hidden_at IS NULL
      AND ${visibleSql(sight, 'activities', 'a')} AND ${visibleSql(sight, 'activity_links', 'l')})`;
}

function eventRow(row: EventRow & { people: number }): SafeHtml {
  return html`<tr>
    <td><a href="${eventPath(row.id)}">${row.name}</a></td>
    <td>${dateTag(row.held_on)}</td>
    <td>${row.location ?? ''}</td>
    <td>${row.people}</td>
  </tr>`;
}

/** Every active event, newest first, with the number of people the viewer can see were met there. */
export function eventsPage(db: DatabaseSync, actor: Actor): SafeHtml {
  const rows = db
    .prepare(
      `SELECT e.*, ${peopleCount(sightOf(db, actor))} AS people FROM events e
       WHERE e.archived_at IS NULL ORDER BY e.held_on DESC, e.name COLLATE NOCASE, e.id`,
    )
    .all() as (EventRow & { people: number })[];
  const scan = WRITE_ROLES.includes(actor.role)
    ? html`<a class="button primary" href="/cards/new">${cardActionLabel()}</a>`
    : undefined;
  return layout(
    'Events',
    html`${pageHeader('Events', 'Where the team met people. Counts show only what you can see.', scan)}
    ${listCard(table(['Event', 'Date', 'Where', 'People met'], rows.map(eventRow), 'No events yet.', [4]))}`,
  );
}

export type MetRow = {
  contactId: string;
  name: string;
  companyId: string | null;
  company: string | null;
  metBy: string | null;
  follow: string | null;
};

function metQuery(sight: Sight): string {
  const task = `SELECT t.id || '|' || t.status || '|' || COALESCE(t.due_on, '') FROM tasks t
    WHERE t.contact_id = l.contact_id AND t.type = 'follow_up' AND t.created_at >= a.created_at
      AND ${visibleSql(sight, 'tasks', 't')} ORDER BY t.created_at, t.id LIMIT 1`;
  const company = `SELECT cl.company_id FROM activity_links cl
    WHERE cl.activity_id = a.id AND cl.company_id IS NOT NULL
      AND ${visibleSql(sight, 'activity_links', 'cl')} ORDER BY cl.rowid LIMIT 1`;
  return `SELECT l.contact_id AS contactId, c.display_name AS name, u.display_name AS metBy,
      (${task}) AS follow, co.id AS companyId, co.legal_name AS company
    FROM activities a
    JOIN activity_links l ON l.activity_id = a.id AND l.contact_id IS NOT NULL
    JOIN contacts c ON c.id = l.contact_id
    LEFT JOIN users u ON u.id = a.created_by
    LEFT JOIN companies co ON co.id = (${company})
    WHERE a.event_id = ? AND a.hidden_at IS NULL
      AND ${visibleSql(sight, 'activities', 'a')} AND ${visibleSql(sight, 'activity_links', 'l')}
    ORDER BY a.occurred_at DESC, c.display_name COLLATE NOCASE, a.id`;
}

function addFollowUpForm(eventId: string, row: MetRow): SafeHtml {
  return postForm(
    `${eventPath(eventId)}/follow-up`,
    'Add follow-up',
    [html`<input type="hidden" name="contactId" value="${row.contactId}" />`],
    undefined,
    { small: true, variant: 'secondary' },
  );
}

function followUpCell(eventId: string, row: MetRow, canWrite: boolean): SafeHtml {
  const [taskId, status, due] = (row.follow ?? '').split('|');
  if (taskId && status === 'open') {
    return html`${pill('Open', 'info')}
      <a href="${taskPath(taskId)}">Follow-up due ${longDate(due ?? '')}</a>`;
  }
  if (taskId && status === 'done') {
    return html`${pill('Done', 'good')} <a href="${taskPath(taskId)}">Follow-up</a>`;
  }
  return html`${pill('No follow-up', 'warn')} ${canWrite ? addFollowUpForm(eventId, row) : ''}`;
}

type MetContext = { db: DatabaseSync; sight: Sight; event: EventRow; canWrite: boolean };

function metRow(context: MetContext, row: MetRow): SafeHtml {
  const company = row.companyId
    ? html`<a href="${companyPath(row.companyId)}">${row.company}</a>`
    : '';
  const deals = dealsSince(context.db, context.sight, context.event.held_on, row);
  return html`<tr>
    <td><a href="${contactPath(row.contactId)}">${row.name}</a></td>
    <td>${company}</td>
    <td>${row.metBy ?? ''}</td>
    <td>${followUpCell(context.event.id, row, context.canWrite)}</td>
    <td>${dealsSinceCell(deals)}</td>
  </tr>`;
}

/** The people met at an event that the viewer may see; the follow-up button acts only on these. */
export function peopleMet(db: DatabaseSync, actor: Actor, eventId: string): MetRow[] {
  return db.prepare(metQuery(sightOf(db, actor))).all(eventId) as MetRow[];
}

export function loadEvent(db: DatabaseSync, id: string): EventRow {
  const row = db.prepare('SELECT * FROM events WHERE id = ?').get(id) as EventRow | undefined;
  if (!row) {
    throw new AppError(404, 'Event not found');
  }
  return row;
}

/** One event and the people met there that the viewer may see, each with the follow-up's state. */
export function eventPage(db: DatabaseSync, actor: Actor, id: string): SafeHtml {
  const event = loadEvent(db, id);
  const rows = peopleMet(db, actor, id);
  const context = {
    db,
    sight: sightOf(db, actor),
    event,
    canWrite: WRITE_ROLES.includes(actor.role),
  };
  const where = [longDate(event.held_on), event.location].filter(Boolean).join(' · ');
  const badge = event.archived_at ? pill('Archived', 'warn') : undefined;
  return layout(
    recordTitle('Event', event.name),
    html`${breadcrumb('Events', '/events', event.name)}
    ${pageHeader(event.name, where, undefined, badge)}
    ${card(
      'People met',
      table(
        ['Person', 'Company', 'Met by', 'Follow-up', 'Deals since'],
        rows.map((row) => metRow(context, row)),
        'Nobody you can see was met here yet.',
      ),
    )}`,
  );
}

function adminRow(row: EventRow): SafeHtml {
  const base = eventPath(row.id);
  const admin = `/admin/events/${encodeURIComponent(row.id)}`;
  const edit = addDetails({
    id: `edit-${row.id}`,
    summary: 'Edit',
    formAction: `${admin}/update`,
    body: postForm(
      `${admin}/update`,
      'Save',
      [
        textField('Name', 'name', row.name, { required: true, max: 120 }),
        dateField('Date', 'heldOn', row.held_on, true),
        textField('Where', 'location', row.location ?? '', { max: 120 }),
      ],
      row.version,
    ),
  });
  const toggle = row.archived_at ? 'restore' : 'archive';
  const label = row.archived_at ? 'Restore' : 'Archive';
  const archive = postForm(`${admin}/${toggle}`, label, [], row.version, { small: true });
  return html`<tr>
    <td><a href="${base}">${row.name}</a> ${row.archived_at ? pill('Archived', 'warn') : ''}</td>
    <td>${dateTag(row.held_on)}</td>
    <td>${edit}</td>
    <td>${archive}</td>
  </tr>`;
}

/** Settings: rename or archive events. Anyone who writes adds new ones from the card form. */
export function adminEventsPage(db: DatabaseSync): SafeHtml {
  const rows = db
    .prepare('SELECT * FROM events ORDER BY held_on DESC, name COLLATE NOCASE, id')
    .all() as EventRow[];
  return layout(
    'Events settings',
    html`${pageHeader('Events', 'Rename or archive events. Archived events leave the card form picker.')}
    ${listCard(table(['Event', 'Date', '', ''], rows.map(adminRow), 'No events yet.'))}`,
  );
}
