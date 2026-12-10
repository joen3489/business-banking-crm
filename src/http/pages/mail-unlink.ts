import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { AppError } from '../../errors.ts';
import { mayUnlinkEmail } from '../../mail/message-access.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { card, pageHeader } from './layout-widgets.ts';
import { activityPath, linkedRecords } from './timeline.ts';
import type { LinkedRecord } from './timeline.ts';
import { postForm } from './widgets.ts';

type LinkRow = Record<string, string | null>;

function loadLink(db: DatabaseSync, activityId: string, linkId: string): LinkRow {
  const link = db
    .prepare(
      `SELECT l.* FROM activity_links l JOIN activities a ON a.id = l.activity_id
       WHERE l.id = ? AND l.activity_id = ? AND a.mail_message_id IS NOT NULL`,
    )
    .get(linkId, activityId) as LinkRow | undefined;
  if (!link) {
    throw new AppError(404, 'Logged email not found');
  }
  return link;
}

/** The other company and deal links on the email that this person may also take off. */
function companions(
  db: DatabaseSync,
  actor: Actor,
  activityId: string,
  linkId: string,
): LinkedRecord[] {
  return linkedRecords(db, [activityId]).filter((entry) => {
    if (entry.linkId === linkId || (entry.key !== 'companyId' && entry.key !== 'dealId')) {
      return false;
    }
    const row = loadLink(db, activityId, entry.linkId);
    return mayUnlinkEmail(db, actor, activityId, row);
  });
}

function tickbox(entry: LinkedRecord): SafeHtml {
  return html`<li>
    <label
      ><input type="checkbox" name="alsoLinkIds" value="${entry.linkId}" checked />
      ${entry.label}</label
    >
  </li>`;
}

/** "Unlink from this record", asked once: lists the links that came with it, ticked, to go too. */
export function unlinkEmailPage(
  db: DatabaseSync,
  actor: Actor,
  activityId: string,
  linkId: string,
): SafeHtml {
  const link = loadLink(db, activityId, linkId);
  if (!mayUnlinkEmail(db, actor, activityId, link)) {
    throw new AppError(403, 'Only the mailbox owner, the record owner or an admin can unlink');
  }
  const others = companions(db, actor, activityId, linkId);
  const action = activityPath(activityId, `/links/${encodeURIComponent(linkId)}/unlink-email`);
  const extra = others.length
    ? html`<p>These links came with it. Untick any you want to keep.</p>
        <ul class="plain-list">
          ${others.map(tickbox)}
        </ul>`
    : html`<p class="sub">No other links on this email.</p>`;
  return layout(
    'Unlink email',
    html`${pageHeader(
      'Unlink this email from the record',
      'The message stays in the mailbox. Only its links on the timelines change.',
    )}
    ${card('Confirm', postForm(action, 'Unlink', [extra]))}`,
  );
}
