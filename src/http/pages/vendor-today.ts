import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { sightOf } from '../../auth/sight.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { emptyRow } from './record-layout.ts';
import { overdueCount } from './vendor-data.ts';

/** One line when vendor reports are overdue: a banker's own deals; managers and admins see every deal. */
export function vendorOverdueSection(db: DatabaseSync, actor: Actor, today: string): SafeHtml | '' {
  if (actor.role === 'analyst') {
    return '';
  }
  const mine = actor.role === 'banker';
  const count = overdueCount(db, sightOf(db, actor), mine ? actor.id : null, today);
  if (count === 0) {
    return '';
  }
  const href = `/vendors/orders?overdue=1${mine ? '&owner=mine' : ''}`;
  return emptyRow(
    `Vendor reports overdue: ${count}`,
    html`<a class="button small" href="${href}">View</a>`,
  );
}
