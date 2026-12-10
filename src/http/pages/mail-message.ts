import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { WRITERS } from '../../commands/shared.ts';
import { AppError } from '../../errors.ts';
import { mayUnlinkEmail, mayViewStoredMessage } from '../../mail/message-access.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { card } from './layout-widgets.ts';
import { recordColumns, recordHeader, summaryList } from './record-layout.ts';
import { activityPath, whenText } from './timeline.ts';
import { postForm, table } from './widgets.ts';

export function storedMessagePath(activityId: string): string {
  return `${activityPath(activityId)}/message`;
}

type Stored = {
  id: string;
  subject: string;
  body_text: string;
  sent_at: string;
  from_address: string;
  from_name: string | null;
};

type Person = { role: string; address: string; name: string | null };

function addressText(name: string | null, address: string): string {
  return name ? `${name} <${address}>` : address;
}

/** The stored message of a logged email. Anyone but the mailbox owner or an admin gets a 404. */
export function storedMessagePage(db: DatabaseSync, actor: Actor, activityId: string): SafeHtml {
  const message = db
    .prepare(
      `SELECT m.id, m.subject, m.body_text, m.sent_at, m.from_address, m.from_name
       FROM activities a JOIN mail_messages m ON m.id = a.mail_message_id WHERE a.id = ?`,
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
        card(
          'Stored message',
          html`${summary}
            <p class="activity-body">${message.body_text}</p>`,
        ),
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
    ? (db.prepare('SELECT * FROM activity_links WHERE id = ?').get(linkId) as
        Record<string, string | null> | undefined)
    : undefined;
  if (!linkId || !link || !mayUnlinkEmail(db, actor, activityId, link)) {
    return '';
  }
  return postForm(
    activityPath(activityId, `/links/${encodeURIComponent(linkId)}/unlink-email`),
    'Unlink from this record',
    [],
    undefined,
    { confirm: true, variant: 'secondary' },
  );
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
