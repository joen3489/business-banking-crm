import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { sightOf } from '../../auth/sight.ts';
import { configuredToday } from '../../dates.ts';
import { AppError } from '../../errors.ts';
import { isLendingProduct } from '../../domain/products.ts';
import { COMPETITORS, LOST_REASONS } from '../../domain/vocab.ts';
import { html, layout, registerSavedNotice } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { dealPath } from '../paths.ts';
import { loadDealDetail } from './deal-data.ts';
import { card, pageHeader } from './layout-widgets.ts';
import { breadcrumb } from './record-layout.ts';
import { termLabel } from './terms.ts';
import {
  dateField,
  moneyField,
  postForm,
  selectField,
  textField,
  vocabOptions,
} from './widgets.ts';

export type CloseOutcome = 'win' | 'lose';

/** The second page of closing a deal: the figures and the reason, shown before anything is saved. */
/** The lose page says what a reason records; the win page what the closed amount is. */
function closeNote(won: boolean): SafeHtml {
  return html`<p class="sub">
    ${
      won
        ? termLabel('closedAmount', 'Closed amount')
        : html`${termLabel('lostReason', 'Reason')}: the member's outcome, never a credit decision.`
    }
  </p>`;
}

export function dealClosePage(
  db: DatabaseSync,
  actor: Actor,
  id: string,
  outcome: CloseOutcome,
  returnTo: string,
): SafeHtml {
  const deal = loadDealDetail(db, sightOf(db, actor), id);
  if (!deal) {
    throw new AppError(404, 'Deal not found');
  }
  if (deal.status !== 'open') {
    throw new AppError(409, 'This deal is already closed');
  }
  const won = outcome === 'win';
  const fields = won
    ? [
        moneyField(
          'Closed amount',
          'closedAmountDollars',
          deal.amount_cents,
          deal.pipeline_kind === 'product',
        ),
      ]
    : [
        selectField('Reason', 'lostReason', vocabOptions(LOST_REASONS), '', 'Choose a reason'),
        selectField(
          'Which lender (if they chose another lender)',
          'lostCompetitor',
          vocabOptions(COMPETITORS),
          '',
          'Not known',
        ),
        textField('Detail', 'lostDetail', '', { max: 500 }),
      ];
  const form = postForm(
    dealPath(id, `/${outcome}`),
    won ? 'Win this deal' : 'Mark lost',
    [
      ...fields,
      dateField('Closed on', 'closedOn', configuredToday()),
      html`<input type="hidden" name="returnTo" value="${returnTo}" />`,
    ],
    deal.version,
    { variant: 'primary' },
  );
  const title = won ? `Win ${deal.name}?` : `Lose ${deal.name}?`;
  const cancel = html`<p><a href="${dealPath(id)}">Cancel and go back to the deal</a></p>`;
  return layout(
    title,
    html`${breadcrumb('Deals', '/deals', won ? 'Win' : 'Lose', { label: deal.name, href: dealPath(id) })}
    ${pageHeader(title, deal.company_name)}
    ${card(won ? 'Confirm the win' : 'Confirm the loss', html`${closeNote(won)}${form}${cancel}`)}`,
  );
}

/** Only a lending product becomes a loan, so only its win offers to book one. */
export function offersLoan(db: DatabaseSync, product: string): boolean {
  return isLendingProduct(db, product);
}

/** After a win: "Saved. Deal won." and, for a lending product, a link to book the loan. */
registerSavedNotice('won', (query) => {
  const dealId = query.get('deal') ?? '';
  const book =
    query.has('loan') && dealId
      ? html` <a class="button small" href="/loans/new?dealId=${encodeURIComponent(dealId)}"
          >Add the booked loan</a
        >`
      : '';
  return html`<div class="notice board-notice" role="status">
    <span>Saved. Deal won.</span>${book}
  </div>`;
});
