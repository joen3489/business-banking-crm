import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { visibleSql } from '../../auth/scope.ts';
import { sightOf } from '../../auth/sight.ts';
import { formatCents } from '../../money.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { dealPath } from '../paths.ts';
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

/** The company page's list of its deals, open first, with a link to start a new one. */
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
        <td>${recordIdentity(dealPath(deal.id), deal.name)}</td>
        <td>${deal.stage_name}</td>
        <td>${deal.amount_cents === null ? '' : formatCents(deal.amount_cents)}</td>
        <td>${statusPill(deal.status)}</td>
      </tr>`,
  );
  const add =
    actor.role === 'analyst'
      ? ''
      : html`<p>
          <a
            class="button primary small"
            href="/deals/new?companyId=${encodeURIComponent(companyId)}"
            >New deal</a
          >
        </p>`;
  if (deals.length === 0) {
    return emptyRow('No deals yet', add);
  }
  return card(
    'Deals',
    html`${add} ${table(['Deal', 'Stage', 'Amount', 'Status'], rows, 'No deals yet.', [3])}`,
  );
}
