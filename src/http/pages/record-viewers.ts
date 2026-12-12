import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { hiddenUserIds, reportSight } from '../audit-data.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { card } from './layout-widgets.ts';
import { whenTag, zoneNote } from './when.ts';

const VIEWER_LIMIT = 100;

type Viewer = { user_id: string; name: string | null; role: string | null; viewed_at: string };

/** Admins and managers read who opened a record; everyone else sees only the changes. */
export function mayReadViewers(actor: Actor): boolean {
  return actor.role === 'admin' || actor.role === 'manager';
}

/** "Changes" and "Viewed by" as two tabs on the record's Changes card. */
export function changeTabs(path: string, current: 'changes' | 'viewed'): SafeHtml {
  const mark = (tab: string) => (tab === current ? 'true' : 'false');
  return html`<nav class="view-tabs" aria-label="Changes and views">
    <a href="${path}#changes" aria-current="${mark('changes')}">Changes</a>
    <a href="${path}?changes=viewed#changes" aria-current="${mark('viewed')}">Viewed by</a>
  </nav>`;
}

/** The record's newest views, leaving out people the viewer's report may not show. */
function viewersOf(db: DatabaseSync, actor: Actor, type: string, id: string): Viewer[] {
  const hidden = new Set(actor.role === 'admin' ? [] : hiddenUserIds(db, reportSight(db, actor)));
  const rows = db
    .prepare(
      `SELECT v.user_id, u.display_name AS name, u.role, v.viewed_at
       FROM record_views v LEFT JOIN users u ON u.id = v.user_id
       WHERE v.record_type = ? AND v.record_id = ? ORDER BY v.id DESC LIMIT ${VIEWER_LIMIT * 4}`,
    )
    .all(type, id) as Viewer[];
  return rows.filter((row) => !hidden.has(row.user_id)).slice(0, VIEWER_LIMIT);
}

export function viewedByCard(
  db: DatabaseSync,
  actor: Actor,
  record: { type: string; id: string; path: string },
): SafeHtml {
  const viewers = viewersOf(db, actor, record.type, record.id);
  const items = viewers.map(
    (row) =>
      html`<li class="change-row">
        <span class="sub">${whenTag(row.viewed_at)}</span>
        <strong>${row.name ?? row.user_id}</strong>
        <span class="sub">${row.role ?? ''}</span>
      </li>`,
  );
  const list = items.length
    ? html`<ul class="changes">
        ${items}
      </ul>`
    : html`<p class="muted">Nobody has opened this page yet.</p>`;
  return card(
    'Changes',
    html`<div id="changes">
      ${changeTabs(record.path, 'viewed')}
      <p class="sub">
        Who opened this page, newest first. Nothing on the page is recorded. ${zoneNote()}
      </p>
      ${list}
    </div>`,
  );
}
