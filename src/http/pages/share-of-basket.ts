import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { SIGHT_CHECKED, visibleSql } from '../../auth/scope.ts';
import { sightOf } from '../../auth/sight.ts';
import type { Sight } from '../../auth/sight.ts';
import { configuredToday } from '../../dates.ts';
import { activeChoices } from '../../domain/choices.ts';
import { productDealSql } from '../../domain/relationships.ts';
import { PRODUCTS, PRODUCT_FAMILIES, labelOf } from '../../domain/vocab.ts';
import { formatCents } from '../../money.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { dealPath } from '../paths.ts';
import { card } from './layout-widgets.ts';
import { table } from './table.ts';

export type BasketDeal = {
  id: string;
  name: string;
  stage_name: string;
  product: string;
  family: string | null;
  amount_cents: number | null;
  probability_bps: number;
  owner_name: string | null;
};

export type Basket = {
  deals: BasketDeal[];
  /** Active families with no open product deal the viewer sees: the whitespace. */
  undiscussed: (readonly [string, string])[];
  openCents: number;
  weightedCents: number;
  wonThisYearCents: number;
};

export function weightedOf(deal: { amount_cents: number | null; probability_bps: number }): number {
  return Math.round(((deal.amount_cents ?? 0) * deal.probability_bps) / 10_000);
}

function openProductDeals(db: DatabaseSync, sight: Sight, companyId: string): BasketDeal[] {
  return db
    .prepare(
      `SELECT d.id, d.name, s.name AS stage_name, d.product, d.amount_cents, d.probability_bps,
              (SELECT pr.family FROM products pr WHERE pr.key = d.product) AS family,
              u.display_name AS owner_name
       FROM deals d JOIN pipeline_stages s ON s.id = d.stage_id
       LEFT JOIN users u ON u.id = d.owner_id
       WHERE d.company_id = ? AND d.status = 'open' AND d.archived_at IS NULL
         AND ${productDealSql('d')} AND ${visibleSql(sight, 'deals', 'd')}`,
    )
    .all(companyId) as BasketDeal[];
}

function wonThisYear(db: DatabaseSync, sight: Sight, companyId: string, today: string): number {
  const row = db
    .prepare(
      `SELECT COALESCE(SUM(d.closed_amount_cents), 0) AS cents FROM deals d
       WHERE d.company_id = ? AND d.status = 'won' AND d.closed_on >= ?
         AND ${productDealSql('d')} AND ${visibleSql(sight, 'deals', 'd')}`,
    )
    .get(companyId, `${today.slice(0, 4)}-01-01`) as { cents: number };
  return row.cents;
}

/** The company's open product deals the viewer sees, grouped by family in catalog order, with totals. */
export function basketOf(db: DatabaseSync, sight: Sight, companyId: string, today: string): Basket {
  const families = activeChoices(PRODUCT_FAMILIES);
  const order = (family: string | null) => families.findIndex(([key]) => key === family);
  const deals = openProductDeals(db, sight, companyId).sort(
    (first, second) =>
      order(first.family) - order(second.family) || first.name.localeCompare(second.name),
  );
  const held = new Set(deals.map((deal) => deal.family));
  return {
    deals,
    undiscussed: families.filter(([key]) => !held.has(key)),
    openCents: deals.reduce((sum, deal) => sum + (deal.amount_cents ?? 0), 0),
    weightedCents: deals.reduce((sum, deal) => sum + weightedOf(deal), 0),
    wonThisYearCents: wonThisYear(db, sight, companyId, today),
  };
}

const cents = (value: number | null) => (value === null ? '' : formatCents(value));

function dealRow(deal: BasketDeal): SafeHtml {
  return html`<tr>
    <td>${labelOf(PRODUCT_FAMILIES, deal.family)}</td>
    <td><a href="${dealPath(deal.id)}">${labelOf(PRODUCTS, deal.product)}</a></td>
    <td>${deal.stage_name}</td>
    <td>${cents(deal.amount_cents)}</td>
    <td>${formatCents(weightedOf(deal))}</td>
    <td>${deal.owner_name ?? 'Unassigned'}</td>
  </tr>`;
}

/** One row of whitespace: the family has no open deal, and a writer starts one in a click. */
function undiscussedRow(
  family: readonly [string, string],
  companyId: string,
  writer: boolean,
): SafeHtml {
  const query = new URLSearchParams({ family: family[0], companyId }).toString();
  const start = writer ? html`<a href="/deals/new?${query}">Start a deal</a>` : '';
  return html`<tr class="basket-empty">
    <td>${family[1]}</td>
    <td colspan="5"><span class="muted">Not yet discussed</span> ${start}</td>
  </tr>`;
}

function totalsLine(basket: Basket): SafeHtml {
  return html`<p>
    <strong>Open: ${formatCents(basket.openCents)}</strong> · Weighted:
    ${formatCents(basket.weightedCents)} · Won this year: ${formatCents(basket.wonThisYearCents)}
  </p>`;
}

/** "Share of basket": what the company is discussing with us, family by family, and what it is not. */
export function basketCard(
  db: DatabaseSync,
  actor: Actor,
  companyId: string,
  offerAdd = false,
): SafeHtml {
  const basket = basketOf(db, sightOf(db, actor), companyId, configuredToday());
  const writer = actor.role !== 'analyst';
  const rows = [
    ...basket.deals.map(dealRow),
    ...basket.undiscussed.map((family) => undiscussedRow(family, companyId, writer)),
  ];
  const headers = ['Family', 'Product', 'Stage', 'Amount', 'Weighted', 'Owner'];
  // The company page has New deal in its action bar; a relationship deal's page offers it here.
  const add =
    writer && offerAdd
      ? html`<a class="button small" href="/deals/new?companyId=${encodeURIComponent(companyId)}"
          >Add a product deal</a
        >`
      : '';
  return card(
    'Share of basket',
    html`${totalsLine(basket)} ${add}
      <div class="scroll-x">${table(headers, rows, 'No product families yet.', [4, 5])}</div>`,
  );
}

/** The company page's share of basket. */
export function companyBasketPanel(db: DatabaseSync, actor: Actor, companyId: string): SafeHtml {
  return basketCard(db, actor, companyId);
}

/** A relationship deal's page shows its company's basket; a product deal's page shows nothing here. */
export function dealBasketPanel(db: DatabaseSync, actor: Actor, dealId: string): SafeHtml | '' {
  const deal = db
    .prepare(
      `SELECT ${SIGHT_CHECKED} d.company_id FROM deals d
       WHERE d.id = ? AND NOT ${productDealSql('d')}`,
    )
    .get(dealId) as { company_id: string } | undefined;
  return deal ? basketCard(db, actor, deal.company_id, true) : '';
}
