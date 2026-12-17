import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { visibleSql } from '../../auth/scope.ts';
import { sightOf } from '../../auth/sight.ts';
import { formatWholeDollars } from '../../money.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath, dealPath } from '../paths.ts';
import { statusPill } from './deals.ts';
import { card } from './layout-widgets.ts';
import { emptyRow, recordIdentity } from './record-layout.ts';
import { table } from './widgets.ts';

type CompanyDeal = {
  id: string;
  name: string;
  stage_name: string;
  status: string;
  amount_cents: number | null;
};

/** The company page's list of its deals, open first. New deal is in the page's action bar. */
export function companyDealsPanel(db: DatabaseSync, actor: Actor, companyId: string): SafeHtml {
  const deals = db
    .prepare(
      `SELECT d.id, d.name, s.name AS stage_name, d.status, d.amount_cents
       FROM deals d JOIN pipeline_stages s ON s.id = d.stage_id
       WHERE d.company_id = ? AND ${visibleSql(sightOf(db, actor), 'deals', 'd')}
       ORDER BY d.status <> 'open', d.created_at DESC, d.id`,
    )
    .all(companyId) as CompanyDeal[];
  const rows = deals.map(
    (deal) =>
      html`<tr>
        <td class="r-title">${recordIdentity(dealPath(deal.id), deal.name)}</td>
        <td class="r-sub">${deal.stage_name}</td>
        <td class="r-end">
          ${deal.amount_cents === null ? '' : formatWholeDollars(deal.amount_cents)}
        </td>
        <td class="r-act">${statusPill(deal.status)}</td>
      </tr>`,
  );
  if (deals.length === 0) {
    return emptyRow('No deals yet');
  }
  const headers = ['Deal', 'Stage', 'Amount', 'Status'];
  return card('Deals', table(headers, rows, 'No deals yet.', [3], [], { className: 'phone-rows' }));
}

type SiblingDeal = { id: string; name: string; stage_name: string; status: string };

const SIBLINGS_SHOWN = 3;

/**
 * "2 other deals: Tallgrass Farm Supply Term loan (Underwriting), …" under a deal's title: the
 * company's other deals the viewer can see, open first. Empty when there are none.
 */
export function siblingDealsLine(
  db: DatabaseSync,
  actor: Actor,
  deal: { id: string; company_id: string },
): SafeHtml | '' {
  const siblings = db
    .prepare(
      `SELECT d.id, d.name, s.name AS stage_name, d.status
       FROM deals d JOIN pipeline_stages s ON s.id = d.stage_id
       WHERE d.company_id = ? AND d.id <> ? AND ${visibleSql(sightOf(db, actor), 'deals', 'd')}
       ORDER BY d.status <> 'open', d.created_at DESC, d.id`,
    )
    .all(deal.company_id, deal.id) as SiblingDeal[];
  if (siblings.length === 0) {
    return '';
  }
  const noun = siblings.length === 1 ? 'other deal' : 'other deals';
  const links = siblings.slice(0, SIBLINGS_SHOWN).map((sibling, index) => {
    const state = sibling.status === 'open' ? sibling.stage_name : statusWord(sibling.status);
    const link = html`<a href="${dealPath(sibling.id)}">${sibling.name}</a> (${state})`;
    return index === 0 ? link : html`, ${link}`;
  });
  const more = siblings.length - SIBLINGS_SHOWN;
  const rest =
    more > 0
      ? html`, and <a href="${companyPath(deal.company_id)}#sec-deals">${more} more</a>`
      : '';
  return html`<span class="record-connections">${siblings.length} ${noun}: ${links}${rest}</span>`;
}

function statusWord(status: string): string {
  return status.charAt(0).toUpperCase() + status.slice(1);
}
