import type { DatabaseSync } from 'node:sqlite';
import { visibleSql } from '../../auth/scope.ts';
import type { Sight } from '../../auth/sight.ts';
import { formatTileDollars } from '../../money.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { dealPath } from '../paths.ts';

export type DealSince = { id: string; name: string; amount_cents: number | null };

/**
 * The deals the viewer can see that opened on or after the event for the person met there: deals
 * they are on, and deals of the company they were met with.
 */
export function dealsSince(
  db: DatabaseSync,
  sight: Sight,
  heldOn: string,
  person: { contactId: string; companyId: string | null },
): DealSince[] {
  return db
    .prepare(
      `SELECT d.id, d.name, d.amount_cents FROM deals d
       WHERE substr(d.created_at, 1, 10) >= ?1
         AND (d.primary_contact_id = ?2 OR d.company_id = ?3
           OR d.id IN (SELECT x.deal_id FROM deal_contacts x WHERE x.contact_id = ?2))
         AND ${visibleSql(sight, 'deals', 'd')}
       ORDER BY d.created_at, d.id`,
    )
    .all(heldOn, person.contactId, person.companyId ?? '') as DealSince[];
}

/** "1 deal ($275K)" with each deal linked (no amount when none was entered); "None yet" when nothing followed. */
export function dealsSinceCell(deals: DealSince[]): SafeHtml | string {
  if (deals.length === 0) {
    return 'None yet';
  }
  const total = deals.reduce((sum, deal) => sum + (deal.amount_cents ?? 0), 0);
  const noun = deals.length === 1 ? 'deal' : 'deals';
  const links = deals.map((deal) => html`<li><a href="${dealPath(deal.id)}">${deal.name}</a></li>`);
  const amount = total > 0 ? ` (${formatTileDollars(total)})` : '';
  return html`${deals.length} ${noun}${amount}
    <ul class="deals-since">
      ${links}
    </ul>`;
}
