import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { SIGHT_CHECKED } from '../../auth/scope.ts';
import { sightOf } from '../../auth/sight.ts';
import {
  PROMISE_CHECK_DAYS,
  promiseKey,
  treasuryLabels,
  treasuryProducts,
} from '../../commands/deal-promise.ts';
import { WRITERS } from '../../commands/shared.ts';
import { addDays } from '../../domain/key-dates.ts';
import { isLendingProduct } from '../../domain/products.ts';
import { formatWholeDollars } from '../../money.ts';
import { html, registerSavedNotice } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { dealPath, taskPath } from '../paths.ts';
import { card } from './layout-widgets.ts';
import { depositsOf } from './prep-facts.ts';
import { addDetails, summaryList } from './record-layout.ts';
import type { SummaryItem } from './record-layout.ts';
import { dateTag } from './when.ts';
import { moneyField, postForm } from './widgets.ts';

registerSavedNotice(
  'promise',
  () => html`<p class="notice" role="status">Saved. Promised relationship recorded.</p>`,
);

export const PROMISE_PATH = '/promise';

type PromiseDeal = {
  id: string;
  version: number;
  product: string;
  company_id: string;
  expected_deposits_cents: number | null;
  expected_treasury: string | null;
  booked_on: string | null;
  task_id: string | null;
};

/** The deal page has already checked the deal is in sight; its loans and task hang from it. */
function loadPromise(db: DatabaseSync, dealId: string): PromiseDeal | undefined {
  return db
    .prepare(
      `SELECT ${SIGHT_CHECKED} d.id, d.version, d.product, d.company_id, d.expected_deposits_cents,
              d.expected_treasury,
              (SELECT min(COALESCE(l.originated_on, substr(l.created_at, 1, 10))) FROM loans l
                WHERE l.deal_id = d.id AND l.status = 'booked' AND l.archived_at IS NULL) AS booked_on,
              (SELECT t.id FROM tasks t WHERE t.system_key = ?) AS task_id
       FROM deals d WHERE d.id = ?`,
    )
    .get(promiseKey(dealId), dealId) as PromiseDeal | undefined;
}

function checkLine(deal: PromiseDeal): SafeHtml {
  if (deal.task_id) {
    return html`<a href="${taskPath(deal.task_id)}">A follow-up task was opened</a>`;
  }
  if (!deal.booked_on) {
    return html`${PROMISE_CHECK_DAYS} days after the loan is booked`;
  }
  return html`${dateTag(addDays(deal.booked_on, PROMISE_CHECK_DAYS))}`;
}

function facts(db: DatabaseSync, actor: Actor, deal: PromiseDeal): SummaryItem[] {
  const treasury = treasuryLabels(db, deal.expected_treasury);
  const deposits = depositsOf(db, sightOf(db, actor), deal.company_id);
  return [
    {
      label: 'Expected deposits',
      value:
        deal.expected_deposits_cents === null
          ? 'None promised'
          : formatWholeDollars(deal.expected_deposits_cents),
      strong: true,
    },
    { label: 'Treasury products', value: treasury.length ? treasury.join(', ') : 'None promised' },
    {
      label: 'Deposits now',
      value: deposits
        ? `${formatWholeDollars(deposits.cents)} (${deposits.source})`
        : 'No deposit figure from Tableau',
    },
    { label: 'Checked', value: checkLine(deal) },
  ];
}

function editForm(db: DatabaseSync, deal: PromiseDeal): SafeHtml {
  const chosen = new Set((deal.expected_treasury ?? '').split(','));
  const boxes = treasuryProducts(db).map(
    (product) =>
      html`<label
        ><input
          type="checkbox"
          name="expectedTreasury"
          value="${product.key}"
          ${chosen.has(product.key) ? 'checked' : ''}
        />
        ${product.label}</label
      >`,
  );
  const action = dealPath(deal.id, PROMISE_PATH);
  return addDetails({
    id: 'promise',
    summary: 'Change the promise',
    formAction: action,
    body: postForm(
      action,
      'Save',
      [
        moneyField('Expected deposits', 'expectedDepositsDollars', deal.expected_deposits_cents),
        html`<fieldset class="request-starters">
          <legend>Expected treasury products</legend>
          ${boxes}
        </fieldset>`,
      ],
      deal.version,
    ),
  });
}

/**
 * "Promised relationship" on a lending deal: the deposits and treasury products the member expects
 * to bring. Ninety days after the loan is booked the CRM compares Tableau's deposits with the
 * promise and opens one task for the owner when they have not arrived.
 */
export function dealPromisePanel(db: DatabaseSync, actor: Actor, dealId: string): SafeHtml | '' {
  const deal = loadPromise(db, dealId);
  if (!deal || !isLendingProduct(db, deal.product)) {
    return '';
  }
  const writable = (WRITERS as readonly string[]).includes(actor.role);
  return card(
    'Promised relationship',
    html`${summaryList(facts(db, actor, deal))}${writable ? editForm(db, deal) : ''}`,
  );
}
