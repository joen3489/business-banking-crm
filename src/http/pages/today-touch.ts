import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { sightOf } from '../../auth/sight.ts';
import { dueForTouch, touchReason } from '../../domain/touch.ts';
import type { DueCompany, TouchOwners } from '../../domain/touch.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath } from '../paths.ts';
import { pill } from './layout-widgets.ts';
import { openFormLink } from './record-bar.ts';
import { emptyRow } from './record-layout.ts';
import { tip } from './tip.ts';
import type { TodayView } from './today-scope.ts';
import { isManagerActor } from './today-scope.ts';

const OWN_LIMIT = 10;
const PER_BANKER = 5;

export const TOUCH_RULE =
  'Companies with a tier whose last call, meeting or email is older than the tier allows. Notes and meetings still to come do not count.';

const TITLE = 'Relationships due for a touch';

function item(row: DueCompany, today: string, writer: boolean): SafeHtml {
  const log = writer ? openFormLink(companyPath(row.id), 'log-call', 'Log a call') : '';
  return html`<li>
    ${pill('Touch', 'warn')}
    <span class="attention-text"
      ><a class="attention-title" href="${companyPath(row.id)}">${row.legal_name}</a>
      <div class="sub">${touchReason(row, today)}</div></span
    >
    <div class="attention-actions">${log}</div>
  </li>`;
}

function touchCard(count: number, body: SafeHtml): SafeHtml {
  return html`<section class="card">
    <h2>${tip(`${TITLE} (${count})`, TOUCH_RULE, 'due for a touch')}</h2>
    <div class="card-body">${body}</div>
  </section>`;
}

/** Whose companies the section reads: the viewer's own, or a manager's line on the team view. */
export function touchOwnersFor(db: DatabaseSync, actor: Actor, team: boolean): TouchOwners {
  if (!team) {
    return { ownerId: actor.id };
  }
  const { manages } = sightOf(db, actor);
  return manages === 'all' ? 'all' : { unitIds: manages };
}

/** A manager's list, one block per banker in their line, each linking to that banker's view. */
function byBanker(rows: DueCompany[], today: string, writer: boolean): SafeHtml {
  const groups = new Map<string, DueCompany[]>();
  rows.forEach((row) => {
    const key = row.owner_id ?? '';
    groups.set(key, [...(groups.get(key) ?? []), row]);
  });
  const ordered = [...groups.values()].sort((left, right) =>
    (left[0]?.owner_name ?? '').localeCompare(right[0]?.owner_name ?? ''),
  );
  return html`${ordered.map((group) => {
    const first = group[0] as DueCompany;
    const href = `/companies?due=1&owner=${encodeURIComponent(first.owner_id ?? '')}`;
    return html`<h3><a href="${href}">${first.owner_name ?? 'Unassigned'} (${group.length})</a></h3>
      <ul class="attention">
        ${group.slice(0, PER_BANKER).map((row) => item(row, today, writer))}
      </ul>`;
  })}`;
}

/**
 * "Relationships due for a touch": the viewer's own tiered companies past their cadence, longest
 * overdue first; on a manager's team view, every banker's in their line, grouped by banker.
 */
export function touchSection(
  db: DatabaseSync,
  actor: Actor,
  today: string,
  view?: TodayView,
): SafeHtml {
  const team = view?.scope === 'team' && isManagerActor(actor);
  const rows = dueForTouch(db, sightOf(db, actor), today, touchOwnersFor(db, actor, team));
  if (rows.length === 0) {
    return emptyRow(`${TITLE}: none right now.`);
  }
  const writer = actor.role !== 'analyst';
  if (team) {
    return touchCard(rows.length, byBanker(rows, today, writer));
  }
  return touchCard(
    rows.length,
    html`<ul class="attention">
        ${rows.slice(0, OWN_LIMIT).map((row) => item(row, today, writer))}
      </ul>
      <p class="card-link"><a href="/companies?due=1&owner=mine">All my companies due</a></p>`,
  );
}
