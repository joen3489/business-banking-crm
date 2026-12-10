import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { visibleSql } from '../../auth/scope.ts';
import { sightOf } from '../../auth/sight.ts';
import { REDACTABLE } from '../../commands/redact.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { words } from './layout-widgets.ts';
import { addDetails } from './record-layout.ts';
import { postForm, selectField, textField } from './widgets.ts';
import type { Option } from './widgets.ts';

export const redactPath = (type: string, id: string) =>
  `/admin/redact/${encodeURIComponent(type)}/${encodeURIComponent(id)}`;

/** The record's own text fields, then its custom values (`custom:<field id>`). */
function fieldOptions(db: DatabaseSync, actor: Actor, type: string, id: string): Option[] {
  const own = (REDACTABLE[type]?.fields ?? []).map((field) => [field, words(field)] as const);
  const custom = db
    .prepare(
      `SELECT f.id, f.label FROM custom_values v JOIN custom_fields f ON f.id = v.field_id
       WHERE v.record_id = ? AND ${visibleSql(sightOf(db, actor), 'custom_values', 'v')}
       ORDER BY f.label`,
    )
    .all(id) as { id: string; label: string }[];
  return [...own, ...custom.map((field) => [`custom:${field.id}`, field.label] as const)];
}

/**
 * A folded "Redact a field" form for administrators; nothing for anyone else. The removed text is
 * replaced on the record and in its change history; the reason is kept in the log.
 */
export function redactForm(db: DatabaseSync, actor: Actor, type: string, id: string): SafeHtml {
  if (actor.role !== 'admin') {
    return html``;
  }
  const action = redactPath(type, id);
  return addDetails({
    id: 'redact',
    summary: 'Redact a field',
    formAction: action,
    body: html`<p class="muted">
        Replaces the text with [redacted] on the record and in its history. This cannot be undone.
      </p>
      ${postForm(action, 'Redact', [
        selectField('Field', 'field', fieldOptions(db, actor, type, id), '', 'Choose a field'),
        textField('Reason', 'reason', '', { required: true, max: 500 }),
      ])}`,
  });
}
