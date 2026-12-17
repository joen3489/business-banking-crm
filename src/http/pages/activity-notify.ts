import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { SIGHT_CHECKED } from '../../auth/scope.ts';
import { html, registerSavedNotice } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { card } from './layout-widgets.ts';
import { notifiablePeople, notifyField } from './notify-picker.ts';
import { activityPath } from './timeline.ts';
import { postForm } from './widgets.ts';
import { dateTag } from './when.ts';

registerSavedNotice(
  'notified',
  () => html`<p class="notice" role="status">Saved. They will see it under "For you" on Today.</p>`,
);

type Told = { display_name: string; seen_at: string | null };

type NotifyActivity = { id: string; kind: string; unit_id: string; hidden_at: string | null };

/** Who has been told about this activity, and whether they opened it. */
function toldList(db: DatabaseSync, activityId: string): SafeHtml | '' {
  const rows = db
    .prepare(
      `SELECT ${SIGHT_CHECKED} u.display_name, n.seen_at FROM activity_notices n
       JOIN users u ON u.id = n.user_id WHERE n.activity_id = ?
       ORDER BY u.display_name COLLATE NOCASE, n.id`,
    )
    .all(activityId) as Told[];
  if (rows.length === 0) {
    return '';
  }
  return html`<ul class="plain">
    ${rows.map(
      (row) =>
        html`<li>
          ${row.display_name}:
          ${row.seen_at ? html`opened ${dateTag(row.seen_at)}` : html`not opened yet`}
        </li>`,
    )}
  </ul>`;
}

/**
 * "Notify a colleague" beside a note, call or meeting the viewer may write on: the people told so
 * far and a form to tell others. The activity page has already checked the viewer sees it.
 */
export function notifyCard(
  db: DatabaseSync,
  actor: Actor,
  activity: NotifyActivity,
  canWrite: boolean,
): SafeHtml | '' {
  if (!['call', 'meeting', 'note'].includes(activity.kind) || activity.hidden_at) {
    return '';
  }
  const told = toldList(db, activity.id);
  const people = canWrite ? notifiablePeople(db, actor, activity.unit_id) : [];
  const action = activityPath(activity.id, '/notify');
  const form =
    people.length > 0
      ? postForm(action, 'Notify', [notifyField(people, 'Choose who to notify')], undefined, {
          variant: 'secondary',
        })
      : '';
  if (!told && !form) {
    return '';
  }
  return card('Notify a colleague', html`${told}${form}`);
}
