import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { SIGHT_CHECKED, visibleSql } from '../../auth/scope.ts';
import { sightOf } from '../../auth/sight.ts';
import type { Sight } from '../../auth/sight.ts';
import { configuredToday } from '../../dates.ts';
import { activeChoices } from '../../domain/choices.ts';
import { holdingsOf } from '../../domain/holdings.ts';
import type { Holding } from '../../domain/holdings.ts';
import { productDealSql, relationshipDealSql } from '../../domain/relationships.ts';
import { PRODUCTS, PRODUCT_FAMILIES, labelOf } from '../../domain/vocab.ts';
import { formatWholeDollars } from '../../money.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { dealPath } from '../paths.ts';
import { holdsCell } from './basket-holdings.ts';
import { card } from './layout-widgets.ts';
import { companyRelationshipsLine } from './relationship-links.ts';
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
  /** What the company holds now (Tableau and booked loans), by family. */
  held: Map<string, Holding[]>;
  /** Active families neither held nor with an open product deal the viewer sees: the gaps. */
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

/** The company's open product deals the viewer sees, by family in catalog order, with holdings and totals. */
export function basketOf(db: DatabaseSync, sight: Sight, companyId: string, today: string): Basket {
  const families = activeChoices(PRODUCT_FAMILIES);
  const order = (family: string | null) => families.findIndex(([key]) => key === family);
  const deals = openProductDeals(db, sight, companyId).sort(
    (first, second) =>
      order(first.family) - order(second.family) || first.name.localeCompare(second.name),
  );
  const held = holdingsOf(db, sight, companyId);
  const discussed = new Set(deals.map((deal) => deal.family));
  return {
    deals,
    held,
    undiscussed: families.filter(([key]) => !discussed.has(key) && !held.has(key)),
    openCents: deals.reduce((sum, deal) => sum + (deal.amount_cents ?? 0), 0),
    weightedCents: deals.reduce((sum, deal) => sum + weightedOf(deal), 0),
    wonThisYearCents: wonThisYear(db, sight, companyId, today),
  };
}

const cents = (value: number | null) => (value === null ? '' : formatWholeDollars(value));

type RowContext = { companyId: string; writer: boolean; relationshipDealId?: string };

/** The new-deal query; from a relationship deal it names it, so the product deal links to it. */
function newDealQuery(fields: Record<string, string>, relationshipDealId?: string): string {
  return new URLSearchParams(
    relationshipDealId ? { ...fields, relationshipDealId } : fields,
  ).toString();
}

function startDeal(family: string, context: RowContext): SafeHtml | '' {
  const query = newDealQuery({ family, companyId: context.companyId }, context.relationshipDealId);
  return context.writer ? html`<a href="/deals/new?${query}">Start a deal</a>` : '';
}

function dealRow(deal: BasketDeal, first: SafeHtml | null): SafeHtml {
  const lead =
    first ??
    html`<td class="r-title"></td>
      <td class="r-end"></td>`;
  return html`<tr>
    ${lead}
    <td class="r-sub r-strong">
      <a href="${dealPath(deal.id)}">${labelOf(PRODUCTS, deal.product)}</a>
    </td>
    <td class="r-sub">${deal.stage_name}</td>
    <td class="r-sub">${cents(deal.amount_cents)}</td>
    <td>${formatWholeDollars(weightedOf(deal))}</td>
    <td class="r-sub">${deal.owner_name ?? 'Unassigned'}</td>
  </tr>`;
}

/** One family's rows: its open deals, or one line saying it is held with no deal, or a gap. */
function familyRows(
  family: readonly [string, string],
  basket: Basket,
  context: RowContext,
): SafeHtml[] {
  const [key, label] = family;
  const held = basket.held.get(key) ?? [];
  const lead = html`<td class="r-title">${label}</td>
    <td class="r-end">${holdsCell(label, held)}</td>`;
  const deals = basket.deals.filter((deal) => deal.family === key);
  if (deals.length) {
    return deals.map((deal, index) => dealRow(deal, index === 0 ? lead : null));
  }
  const note = held.length ? 'No open deal' : 'Not yet discussed';
  const rowClass = held.length ? 'basket-held' : 'basket-empty';
  return [
    html`<tr class="${rowClass}">
      ${lead}
      <td class="r-sub" colspan="5">
        <span class="muted">${note}</span> ${startDeal(key, context)}
      </td>
    </tr>`,
  ];
}

function totalsLine(basket: Basket): SafeHtml {
  return html`<p>
    <strong>Open: ${formatWholeDollars(basket.openCents)}</strong> · Weighted:
    ${formatWholeDollars(basket.weightedCents)} · Won this year:
    ${formatWholeDollars(basket.wonThisYearCents)}
  </p>`;
}

/**
 * "Share of basket": one grid of product families. Each says whether the company holds it now
 * (Tableau and booked loans, with each value's source and date in a tip), lists its open product
 * deals, or marks the gap "Not yet discussed" with Start a deal.
 */
export function basketCard(
  db: DatabaseSync,
  actor: Actor,
  companyId: string,
  relationshipDealId?: string,
): SafeHtml {
  const basket = basketOf(db, sightOf(db, actor), companyId, configuredToday());
  const writer = actor.role !== 'analyst';
  const context = { companyId, writer, relationshipDealId };
  const rows = activeChoices(PRODUCT_FAMILIES).flatMap((family) =>
    familyRows(family, basket, context),
  );
  const headers = ['Family', 'Holds now', 'Open deal', 'Stage', 'Amount', 'Weighted', 'Owner'];
  // The company page has New deal in its action bar; a relationship deal's page offers it here.
  const add =
    writer && relationshipDealId
      ? html`<a
          class="button small"
          href="/deals/new?${newDealQuery({ companyId }, relationshipDealId)}"
          >Add a product deal</a
        >`
      : '';
  const relationships = relationshipDealId ? '' : companyRelationshipsLine(db, actor, companyId);
  return card(
    'Share of basket',
    html`${relationships} ${totalsLine(basket)} ${add}
      <div class="scroll-x">
        ${table(headers, rows, 'No product families yet.', [5, 6], [], {
          className: 'phone-rows',
        })}
      </div>`,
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
       WHERE d.id = ? AND ${relationshipDealSql('d')}`,
    )
    .get(dealId) as { company_id: string } | undefined;
  return deal ? basketCard(db, actor, deal.company_id, dealId) : '';
}
