import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { requireManages } from '../../auth/scope.ts';
import { sightOf, unitVisible } from '../../auth/sight.ts';
import {
  HANDOVER_LABELS,
  HANDOVER_TYPES,
  handoverItems,
  keptForTableau,
  leftWithLeaver,
} from '../../commands/handover-items.ts';
import type { HandoverItems } from '../../commands/handover-items.ts';
import { AppError } from '../../errors.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { card, pageHeader } from './layout-widgets.ts';
import { breadcrumb } from './record-layout.ts';
import { seenUserIds } from './user-pickers.ts';
import { checkboxField, filterActions, postForm, selectField } from './widgets.ts';
import type { Option } from './widgets.ts';

type Leaving = { id: string; display_name: string; unit_id: string; status: string };
const SHOWN = 15;

/** The person leaving, if the viewer can see them and manages their team; else a 404 or 403. */
function leavingUser(db: DatabaseSync, actor: Actor, id: string): Leaving {
  const sight = sightOf(db, actor);
  const user = db
    .prepare('SELECT id, display_name, unit_id, status FROM users WHERE id = ?')
    .get(id) as Leaving | undefined;
  if (!user || !unitVisible(sight, user.unit_id)) {
    throw new AppError(404, 'User not found');
  }
  requireManages(sight, user.unit_id);
  return user;
}

function receiverOptions(db: DatabaseSync, actor: Actor, leavingId: string): Option[] {
  const seen = seenUserIds(db, sightOf(db, actor));
  const rows = db
    .prepare(
      `SELECT id, display_name FROM users
       WHERE status = 'active' AND role <> 'analyst' AND id <> ?
       ORDER BY display_name COLLATE NOCASE, id`,
    )
    .all(leavingId) as { id: string; display_name: string }[];
  return rows.filter((row) => seen.has(row.id)).map((row) => [row.id, row.display_name] as const);
}

function itemList(items: HandoverItems, type: keyof HandoverItems): SafeHtml {
  const rows = items[type];
  const more = rows.length > SHOWN ? html`<li>and ${rows.length - SHOWN} more</li>` : '';
  return html`<details>
    <summary>${HANDOVER_LABELS[type]}: ${rows.length}</summary>
    <ul>
      ${rows.slice(0, SHOWN).map((row) => html`<li>${row.label}</li>`)} ${more}
    </ul>
  </details>`;
}

function previewForm(actor: Actor, leaving: Leaving, toId: string, items: HandoverItems) {
  const choices = HANDOVER_TYPES.filter((type) => items[type].length > 0).map(
    (type) =>
      html`<label
          ><input type="checkbox" name="include" value="${type}" checked /> ${HANDOVER_LABELS[type]}
          (${items[type].length})</label
        >
        ${itemList(items, type)}`,
  );
  const deactivate =
    actor.role === 'admin' && leaving.status === 'active' && leaving.id !== actor.id
      ? checkboxField('Deactivate this user in the same step', 'deactivate', false)
      : html``;
  const hidden = html`<input type="hidden" name="toId" value="${toId}" />`;
  return postForm(`/admin/users/${encodeURIComponent(leaving.id)}/handover`, 'Hand over', [
    hidden,
    ...choices,
    deactivate,
  ]);
}

function keptNote(kept: number): SafeHtml {
  return kept > 0
    ? html`<p class="sub">
        ${kept} ${kept === 1 ? 'company' : 'companies'} kept: their manager is set in Tableau.
      </p>`
    : html``;
}

function stayNote(left: number, leaving: Leaving): SafeHtml {
  return left > 0
    ? html`<p class="sub">
        ${left} deal, prospect list, sequence or enrollment ${left === 1 ? 'stays' : 'stay'} with
        ${leaving.display_name}: it belongs to a team you do not manage, and only that team's
        manager or an admin can move it.
      </p>`
    : html``;
}

export function handoverPage(
  db: DatabaseSync,
  actor: Actor,
  id: string,
  params: URLSearchParams,
): SafeHtml {
  const leaving = leavingUser(db, actor, id);
  const options = receiverOptions(db, actor, id);
  const toId = options.some(([value]) => value === params.get('to'))
    ? (params.get('to') ?? '')
    : '';
  const picker = html`<form class="filters" method="get">
    ${selectField('Hand the work to', 'to', options, toId, 'Choose a person')} ${filterActions()}
  </form>`;
  const items = handoverItems(db, sightOf(db, actor), id, toId || null);
  const total = HANDOVER_TYPES.reduce((sum, type) => sum + items[type].length, 0);
  const done = params.get('done')
    ? html`<p class="notice" role="status">Handover complete.</p>`
    : '';
  const notes = keptNote(keptForTableau(db, id));
  const leftNote = stayNote(leftWithLeaver(db, sightOf(db, actor), id), leaving);
  const body = toId
    ? total > 0
      ? html`${previewForm(actor, leaving, toId, items)}${leftNote}`
      : html`<p>Nothing is left to hand over.</p>
          ${leftNote}`
    : html`<p>Choose who receives the work to see what will move.</p>`;
  return layout(
    'Hand over work',
    html`${breadcrumb('Users', '/admin/users', leaving.display_name)}
    ${pageHeader(`Hand over ${leaving.display_name}'s work`)} ${done}
    ${card('Receiving person', picker)} ${card('What will move', html`${body}${notes}`)}`,
  );
}
