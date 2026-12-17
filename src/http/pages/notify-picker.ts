import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { unitOfUser, visibleSql } from '../../auth/scope.ts';
import { sightOf } from '../../auth/sight.ts';
import { userSeesUnit } from '../../commands/tasks.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';

type Person = { id: string; display_name: string };

/**
 * The team a new note on this record will belong to: a deal's or loan's own team (a note there is
 * handed to it), else the writer's home team. Unknown or hidden records fall back to the writer's.
 */
export function unitForNewNote(
  db: DatabaseSync,
  actor: Actor,
  key: string,
  recordId: string,
): string {
  const table = key === 'dealId' ? 'deals' : key === 'loanId' ? 'loans' : null;
  if (table) {
    const row = db
      .prepare(
        `SELECT r.unit_id FROM ${table} r WHERE r.id = ? AND ${visibleSql(sightOf(db, actor), table, 'r')}`,
      )
      .get(recordId) as { unit_id: string } | undefined;
    if (row) {
      return row.unit_id;
    }
  }
  return unitOfUser(db, actor.id);
}

/**
 * Who can be told about a note in this team: active colleagues whose own sight covers it, the same
 * rule as reassigning a task. The writer is not offered.
 */
export function notifiablePeople(db: DatabaseSync, actor: Actor, unitId: string): Person[] {
  const users = db
    .prepare(
      `SELECT id, display_name FROM users WHERE status <> 'disabled' AND id <> ?
       ORDER BY display_name COLLATE NOCASE, id`,
    )
    .all(actor.id) as Person[];
  return users.filter((user) => userSeesUnit(db, user.id, unitId));
}

/**
 * "Notify a colleague": a fold of tick boxes, one per person who may be told. Ticking someone puts
 * the note in their "For you" list on Today and in their digest; nothing else is sent.
 */
export function notifyField(people: Person[], legend = 'Notify a colleague'): SafeHtml {
  if (people.length === 0) {
    return html``;
  }
  const boxes = people.map(
    (person) =>
      html`<label
        ><input type="checkbox" name="notifyUserIds" value="${person.id}" />
        ${person.display_name}</label
      >`,
  );
  return html`<details class="notify-pick">
    <summary>${legend}</summary>
    <p class="hint">They see it under "For you" on Today and in their digest. No email is sent.</p>
    <div class="choices">${boxes}</div>
  </details>`;
}

/** The fold for a log form on a record page. */
export function notifyFieldFor(
  db: DatabaseSync,
  actor: Actor,
  key: string,
  recordId: string,
): SafeHtml {
  return notifyField(notifiablePeople(db, actor, unitForNewNote(db, actor, key, recordId)));
}
