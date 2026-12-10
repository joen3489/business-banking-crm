import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { sightOf } from '../../auth/sight.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { card, pageHeader, pill } from './layout-widgets.ts';

type Unit = { id: string; parent_id: string | null; name: string; segregated: number };

function peopleIn(db: DatabaseSync, unitId: string): string {
  const rows = db
    .prepare(
      `SELECT display_name FROM users WHERE unit_id = ? AND status = 'active'
       ORDER BY display_name COLLATE NOCASE, id`,
    )
    .all(unitId) as { display_name: string }[];
  return rows.map((row) => row.display_name).join(', ');
}

function branch(db: DatabaseSync, unit: Unit, children: Map<string | null, Unit[]>): SafeHtml {
  const below = children.get(unit.id) ?? [];
  const wall = unit.segregated ? pill('Walled', 'warn') : '';
  const nested = below.length
    ? html`<ul>
        ${below.map((child) => branch(db, child, children))}
      </ul>`
    : '';
  return html`<li>
    <strong>${unit.name}</strong> ${wall}
    <span class="note">${peopleIn(db, unit.id) || 'Nobody yet'}</span>
    ${nested}
  </li>`;
}

/** The teams in the viewer's own line, read only. Admins change the tree under Settings, Teams. */
export function teamTreePage(db: DatabaseSync, actor: Actor): SafeHtml {
  const { manages } = sightOf(db, actor);
  const units = db
    .prepare(
      `SELECT id, parent_id, name, segregated FROM units WHERE archived_at IS NULL
       ORDER BY name COLLATE NOCASE, id`,
    )
    .all() as Unit[];
  const mine = units.filter((unit) => manages === 'all' || manages.includes(unit.id));
  const ids = new Set(mine.map((unit) => unit.id));
  const children = new Map<string | null, Unit[]>();
  for (const unit of mine) {
    const parent = unit.parent_id !== null && ids.has(unit.parent_id) ? unit.parent_id : null;
    children.set(parent, [...(children.get(parent) ?? []), unit]);
  }
  const tops = children.get(null) ?? [];
  const body = tops.length
    ? html`<ul>
        ${tops.map((unit) => branch(db, unit, children))}
      </ul>`
    : html`<p>You do not manage a team.</p>`;
  return layout(
    'Teams',
    html`${pageHeader('Teams', 'Your own line of teams and the people in each.')}
    ${card('Teams', body)}`,
  );
}
