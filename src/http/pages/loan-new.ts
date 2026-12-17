import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { visibleSql } from '../../auth/scope.ts';
import { sightOf } from '../../auth/sight.ts';
import { PRODUCTS, labelOf } from '../../domain/vocab.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath, dealPath } from '../paths.ts';
import { newRecordInputs } from './custom-details.ts';
import { termItems } from './deal-terms.ts';
import { seenUserOptionsFor } from './user-pickers.ts';
import { loanFormFields, termFields } from './loan-forms.ts';
import { card, pageHeader } from './layout-widgets.ts';
import { breadcrumb, cancelLink, loanMoney, summaryList } from './record-layout.ts';
import { postForm } from './widgets.ts';

type DealRow = {
  id: string;
  name: string;
  company_id: string;
  legal_name: string;
  product: string;
  status: string;
  closed_amount_cents: number | null;
  rate_bps: number | null;
  term_months: number | null;
  amortization_months: number | null;
  purpose: string | null;
  collateral: string | null;
  collateral_type: string | null;
};

function findDeal(db: DatabaseSync, actor: Actor, id: string | null): DealRow | undefined {
  if (!id) {
    return undefined;
  }
  return db
    .prepare(
      `SELECT d.id, d.name, d.company_id, c.legal_name, d.product, d.status, d.closed_amount_cents,
              d.rate_bps, d.term_months, d.amortization_months, d.purpose, d.collateral,
              d.collateral_type
       FROM deals d JOIN companies c ON c.id = d.company_id
       WHERE d.id = ? AND ${visibleSql(sightOf(db, actor), 'deals', 'd')}`,
    )
    .get(id) as DealRow | undefined;
}

function bookForm(db: DatabaseSync, actor: Actor, deal: DealRow): SafeHtml {
  const copied = summaryList([
    { label: 'Deal', value: deal.name },
    { label: 'Borrower', value: deal.legal_name },
    { label: 'Product', value: labelOf(PRODUCTS, deal.product) },
    { label: 'Original amount', value: loanMoney(deal.closed_amount_cents) },
    ...termItems({ ...deal, property_address: null, next_step: null, next_step_on: null }).filter(
      (item) => ['Term', 'Amortization', 'Purpose'].includes(item.label),
    ),
  ]);
  const form = postForm(`/loans/book/${encodeURIComponent(deal.id)}`, 'Book loan', [
    ...termFields(
      db,
      {
        rate_bps: deal.rate_bps,
        collateral: deal.collateral,
        collateral_type: deal.collateral_type,
      },
      actor.id,
      seenUserOptionsFor(db, actor),
    ),
    ...newRecordInputs(db, 'loan'),
  ]);
  const links = html`<p>
    <a href="${dealPath(deal.id)}">Back to the deal</a> ·
    <a href="${companyPath(deal.company_id)}">${deal.legal_name}</a>
  </p>`;
  return card('Book a loan from this deal', html`${copied}${form}${links}`);
}

/** A new loan: the booking form when `?dealId=` names a won deal, else the plain form. */
export function loanNewPage(db: DatabaseSync, actor: Actor, url: URL): SafeHtml {
  const deal = findDeal(db, actor, url.searchParams.get('dealId'));
  const header = html`${breadcrumb('Loans', '/loans', 'New loan')}${pageHeader('New loan')}`;
  if (deal?.status === 'won' && deal.closed_amount_cents !== null) {
    return layout('Book a loan', html`${header}${bookForm(db, actor, deal)}`);
  }
  const note = deal
    ? html`<p>${deal.name} is not won yet, so a loan cannot be booked from it.</p>`
    : '';
  const companyId = deal?.company_id ?? url.searchParams.get('companyId') ?? '';
  const fields = [
    ...loanFormFields(
      db,
      { borrower_company_id: companyId },
      actor.id,
      true,
      seenUserOptionsFor(db, actor),
    ),
    ...newRecordInputs(db, 'loan'),
  ];
  return layout(
    'New loan',
    html`${header}${card('Loan', html`${note}${postForm('/loans', 'Create loan', fields, undefined, { grid: true, extraButton: cancelLink('/loans') })}`)}`,
  );
}
