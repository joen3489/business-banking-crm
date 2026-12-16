import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { SIGHT_CHECKED, visibleSql } from '../../auth/scope.ts';
import { sightOf } from '../../auth/sight.ts';
import { WRITERS } from '../../commands/shared.ts';
import { AppError } from '../../errors.ts';
import { isLinkVisible, mayUnlinkEmail, mayViewStoredMessage } from '../../mail/message-access.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { card } from './layout-widgets.ts';
import { recordColumns, recordHeader, summaryList } from './record-layout.ts';
import { activityPath, whenText } from './timeline.ts';
import { table } from './widgets.ts';
import { dayTag } from './when.ts';

export function storedMessagePath(activityId: string): string {
  return `${activityPath(activityId)}/message`;
}

type Stored = {
  id: string;
  subject: string;
  body_text: string;
  body_deleted_at: string | null;
  sent_at: string;
  from_address: string;
  from_name: string | null;
};

type Person = { role: string; address: string; name: string | null };

function addressText(name: string | null, address: string): string {
  return name ? `${name} <${address}>` : address;
}

function bodyOf(message: Stored): SafeHtml {
  if (message.body_deleted_at) {
    return html`<p class="muted">
      The text was deleted under the retention schedule on ${dayTag(message.body_deleted_at)}.
    </p>`;
  }
  return html`<p class="activity-body">${message.body_text}</p>`;
}

/**
 * The stored message of a logged email. Anyone but the mailbox owner or an admin gets a 404, in the
 * same team or not: sight never opens another banker's mailbox.
 */
export function storedMessagePage(db: DatabaseSync, actor: Actor, activityId: string): SafeHtml {
  const message = db
    .prepare(
      `SELECT m.id, m.subject, m.body_text, m.body_deleted_at, m.sent_at, m.from_address, m.from_name
       FROM activities a JOIN mail_messages m ON m.id = a.mail_message_id
       WHERE a.id = ? AND ${visibleSql(sightOf(db, actor), 'activities', 'a')}`,
    )
    .get(activityId) as Stored | undefined;
  if (!message || !mayViewStoredMessage(db, actor, activityId)) {
    throw new AppError(404, 'Message not found');
  }
  const people = db
    .prepare(
      'SELECT role, address, name FROM mail_recipients WHERE message_id = ? ORDER BY role DESC, address',
    )
    .all(message.id) as Person[];
  const rows = people.map(
    (person) =>
      html`<tr>
        <td>${person.role.toUpperCase()}</td>
        <td>${addressText(person.name, person.address)}</td>
      </tr>`,
  );
  const summary = summaryList([
    { label: 'Sent', value: whenText(message.sent_at) },
    { label: 'From', value: addressText(message.from_name, message.from_address) },
  ]);
  return layout(
    message.subject || 'Stored message',
    html`${recordHeader({
      collection: { label: 'Activity', href: activityPath(activityId) },
      title: message.subject || '(no subject)',
    })}
    ${recordColumns(
      [
        card('Stored message', html`${summary} ${bodyOf(message)}`),
        card('Participants', table(['Role', 'Address'], rows, 'No other participants.')),
      ],
      [],
    )}`,
  );
}

function unlinkForm(
  db: DatabaseSync,
  actor: Actor,
  activityId: string,
  linkId: string | undefined,
): SafeHtml | '' {
  const link = linkId
    ? (db
        .prepare(`SELECT ${SIGHT_CHECKED} * FROM activity_links WHERE id = ? AND activity_id = ?`)
        .get(linkId, activityId) as Record<string, string | null> | undefined)
    : undefined;
  const allowed = link && isLinkVisible(db, sightOf(db, actor), link);
  if (!linkId || !link || !allowed || !mayUnlinkEmail(db, actor, activityId, link)) {
    return '';
  }
  const href = activityPath(activityId, `/links/${encodeURIComponent(linkId)}/unlink-email`);
  return html`<a class="button secondary" href="${href}">Unlink from this record</a>`;
}

type EmailRow = { id: string; kind: string; origin: string };

/** On a timeline email entry: "View message" and "Unlink from this record", for those allowed. */
export function emailControls(
  db: DatabaseSync,
  actor: Actor,
  row: EmailRow,
  linkId: string | undefined,
): SafeHtml | '' {
  const isWriter = (WRITERS as readonly string[]).includes(actor.role);
  if (row.kind !== 'email' || row.origin !== 'outlook' || !isWriter) {
    return '';
  }
  const view = mayViewStoredMessage(db, actor, row.id)
    ? html`<a href="${storedMessagePath(row.id)}">View message</a>`
    : '';
  const unlink = unlinkForm(db, actor, row.id, linkId);
  return view || unlink ? html`<div class="timeline-email-controls">${view} ${unlink}</div>` : '';
}
