import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { visibleSql } from '../../auth/scope.ts';
import { sightOf } from '../../auth/sight.ts';
import { mayManageTask } from '../../commands/tasks.ts';
import { FOLLOW_UP_CHOICES } from '../../domain/follow-up.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { dateField, selectField, textField } from './widgets.ts';
import type { Option } from './widgets.ts';

const WHEN_OPTIONS: Option[] = [...FOLLOW_UP_CHOICES, ['custom', 'Custom date']];

type OpenFollowUp = { id: string; title: string; owner_id: string; created_by: string };

/** The open follow-up tasks of a deal's primary contact that the actor may finish. */
export function priorFollowUps(db: DatabaseSync, actor: Actor, dealId: string): OpenFollowUp[] {
  const sight = sightOf(db, actor);
  const tasks = db
    .prepare(
      `SELECT t.id, t.title, t.owner_id, t.created_by FROM tasks t
       JOIN deals d ON d.primary_contact_id = t.contact_id
       WHERE d.id = ? AND t.status = 'open' AND t.type = 'follow_up'
         AND ${visibleSql(sight, 'tasks', 't')} AND ${visibleSql(sight, 'deals', 'd')}
       ORDER BY t.due_on IS NULL, t.due_on, t.id`,
    )
    .all(dealId) as OpenFollowUp[];
  return tasks.filter((task) => mayManageTask(actor, task));
}

function completeBoxes(tasks: OpenFollowUp[]): SafeHtml[] {
  return tasks.map(
    (task) =>
      html`<label class="check-row">
        <input type="checkbox" name="completeTaskId" value="${task.id}" checked />
        Mark done: ${task.title}
      </label>`,
  );
}

/** The optional "Follow up" block of a quick-log form, and any earlier follow-ups to finish. */
export function followUpBlock(prior: OpenFollowUp[]): SafeHtml {
  return html`<fieldset class="follow-up">
    <legend>Follow up</legend>
    ${selectField('Due', 'followUpWhen', WHEN_OPTIONS, '', 'No follow-up')}
    ${dateField('Custom date', 'followUpDate', '')}
    ${textField('Task title', 'followUpTitle', '', { max: 200 })}
    <p class="muted">Leave the title empty for "Follow up: subject".</p>
    ${completeBoxes(prior)}
  </fieldset>`;
}
