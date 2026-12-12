import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { requireVisible, visibleSql } from '../../auth/scope.ts';
import { sightOf } from '../../auth/sight.ts';
import { PAYMENT_FREQUENCIES, PRODUCTS, labelOf } from '../../domain/vocab.ts';
import { formatCents, formatRate } from '../../money.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath, dealPath, loanPath } from '../paths.ts';
import { loanFormFields } from './loan-forms.ts';
import { seenUserOptionsFor } from './user-pickers.ts';
import type { LoanFormValues } from './loan-forms.ts';
import { statusPill, unlinkedPill } from './loan-list.ts';
import { card } from './layout-widgets.ts';
import { customDetailsCard } from './custom-details.ts';
import { loanPanels } from './panels.ts';
import {
  addDetails,
  longDate,
  money,
  panel,
  recordColumns,
  recordHeader,
  summaryList,
} from './record-layout.ts';
import { companyOptions, dateField, moneyField, postForm, selectField } from './widgets.ts';
import { tableauMarker } from './loan-tableau.ts';
import { guarantorsCard } from './loan-guarantors.ts';

export type LoanRecord = LoanFormValues & {
  id: string;
  borrower_company_id: string | null;
  legal_name: string | null;
  deal_id: string | null;
  deal_name: string | null;
  current_balance_cents: number | null;
  balance_as_of: string | null;
  status: string;
  closed_on: string | null;
  officer_name: string | null;
  version: number;
};

/** The loan with its borrower, officer and (visible) deal; a loan outside the viewer's sight is a 404. */
function loadLoan(db: DatabaseSync, actor: Actor, id: string): LoanRecord {
  const sight = sightOf(db, actor);
  requireVisible(db, sight, 'loans', id, 'Loan');
  return db
    .prepare(
      `SELECT l.*, c.legal_name, d.name AS deal_name, u.display_name AS officer_name
       FROM loans l
       LEFT JOIN companies c ON c.id = l.borrower_company_id
       LEFT JOIN deals d ON d.id = l.deal_id AND ${visibleSql(sight, 'deals', 'd')}
       LEFT JOIN users u ON u.id = l.officer_id
       WHERE l.id = ?`,
    )
    .get(id) as LoanRecord;
}

function rateText(loan: LoanRecord): string {
  if (loan.rate_bps === null || loan.rate_bps === undefined) {
    return '';
  }
  const kind = loan.rate_type ? ` ${loan.rate_type}` : '';
  const margin = loan.margin_bps
    ? `, ${loan.rate_index ?? 'index'} + ${formatRate(loan.margin_bps)}`
    : '';
  return `${formatRate(loan.rate_bps)}${kind}${margin}`;
}

function summary(loan: LoanRecord, marker: SafeHtml | ''): SafeHtml {
  const balance = loan.current_balance_cents;
  const asOf = loan.balance_as_of ? ` as of ${longDate(loan.balance_as_of)}` : '';
  const guaranty = loan.sba_guaranty_bps ? formatRate(loan.sba_guaranty_bps) : '';
  return card(
    'Summary',
    html`${marker}${summaryList([
      { label: 'Product', value: labelOf(PRODUCTS, loan.product ?? null) },
      { label: 'Original amount', value: money(loan.original_amount_cents) },
      {
        label: 'Current balance',
        value: balance === null ? 'Not entered' : `${formatCents(balance)}${asOf}`,
        strong: true,
      },
      { label: 'Rate', value: rateText(loan) },
      { label: 'Originated', value: longDate(loan.originated_on ?? null) },
      { label: 'Matures', value: longDate(loan.maturity_on ?? null) },
      { label: 'Payments', value: labelOf(PAYMENT_FREQUENCIES, loan.payment_frequency ?? null) },
      { label: 'SBA guaranty', value: guaranty },
      { label: 'Next annual review', value: longDate(loan.next_review_on ?? null) },
      { label: 'Closed', value: longDate(loan.closed_on) },
      { label: 'Collateral', value: loan.collateral ?? '' },
    ])}`,
  );
}

function balanceCard(loan: LoanRecord, today: string): SafeHtml {
  const action = loanPath(loan.id, '/balance');
  const form = postForm(
    action,
    'Update balance',
    [
      moneyField('Current balance', 'currentBalanceDollars', loan.current_balance_cents, true),
      dateField('As of', 'balanceAsOf', loan.balance_as_of ?? today, true),
    ],
    loan.version,
  );
  return card('Balance', form);
}

function closeCard(loan: LoanRecord, today: string): SafeHtml {
  const action = loanPath(loan.id, '/close');
  const outcomes = [
    ['paid_off', 'Paid off'],
    ['charged_off', 'Charged off'],
  ] as const;
  const form = postForm(
    action,
    'Close loan',
    [
      selectField('Outcome', 'status', [...outcomes], 'paid_off'),
      dateField('Closed on', 'closedOn', today, true),
    ],
    loan.version,
  );
  return addDetails({ id: 'close', summary: 'Close this loan', formAction: action, body: form });
}

function borrowerLink(loan: LoanRecord): SafeHtml {
  return loan.borrower_company_id === null
    ? unlinkedPill()
    : html`<a href="${companyPath(loan.borrower_company_id)}">${loan.legal_name}</a>`;
}

/** The action that gives a borrower-less loan its company; the picker never creates one. */
function linkBorrowerCard(db: DatabaseSync, loan: LoanRecord): SafeHtml {
  const action = loanPath(loan.id, '/link-borrower');
  const picker = selectField(
    'Borrower company',
    'borrowerCompanyId',
    companyOptions(db),
    '',
    'Choose a company',
  );
  return addDetails({
    id: 'link-borrower',
    summary: 'Link borrower company',
    formAction: action,
    body: postForm(action, 'Link borrower company', [picker], loan.version),
  });
}

function sidePanel(db: DatabaseSync, actor: Actor, loan: LoanRecord, writable: boolean): SafeHtml {
  const action = loanPath(loan.id, '/edit');
  const edit =
    writable && loan.closed_on === null
      ? addDetails({
          id: 'edit',
          summary: 'Edit loan',
          formAction: action,
          body: postForm(
            action,
            'Save loan',
            loanFormFields(db, loan, '', false, seenUserOptionsFor(db, actor)),
            loan.version,
          ),
        })
      : '';
  const link = writable && loan.borrower_company_id === null ? linkBorrowerCard(db, loan) : '';
  const deal =
    loan.deal_id && loan.deal_name !== null
      ? html`<p>Booked from <a href="${dealPath(loan.deal_id)}">${loan.deal_name}</a></p>`
      : '';
  return panel(
    html`<h2>Details</h2>
      <p>Borrower: ${borrowerLink(loan)}</p>
      ${link}
      <p>Officer: ${loan.officer_name ?? 'Unassigned'}</p>
      ${deal} ${edit}`,
  );
}

export function loanRecordPage(
  db: DatabaseSync,
  actor: Actor,
  id: string,
  today: string,
  writable: boolean,
): SafeHtml {
  const loan = loadLoan(db, actor, id);
  const title = loan.loan_number
    ? `Loan ${loan.loan_number}`
    : `Loan for ${loan.legal_name ?? 'an unlinked borrower'}`;
  const open = loan.closed_on === null;
  const forms = writable && open ? [balanceCard(loan, today), closeCard(loan, today)] : [];
  const main = [
    summary(loan, tableauMarker(db, actor, loan.id)),
    guarantorsCard(db, loan.id, writable),
    ...forms,
    ...loanPanels.map((loanPanel) => loanPanel(db, actor, loan.id)),
  ];
  return layout(
    title,
    html`${recordHeader({
      collection: { label: 'Loans', href: '/loans' },
      title,
      subtitle: borrowerLink(loan),
      badge: statusPill(loan.status),
      symbol: 'bank',
    })}
    ${recordColumns(
      html`${main}`,
      html`${sidePanel(db, actor, loan, writable)}${customDetailsCard(db, actor, 'loan', loan.id)}`,
    )}`,
  );
}
