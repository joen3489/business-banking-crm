import type { DatabaseSync } from 'node:sqlite';
import { PRODUCTS, labelOf } from '../../domain/vocab.ts';
import { formatCents, formatRate } from '../../money.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath, loanPath } from '../paths.ts';
import { columnKeys, columnOffers, customOffers } from './column-chooser.ts';
import { customColumns, listColumnFields } from './custom-list.ts';
import { pill, words } from './layout-widgets.ts';
import type { Tone } from './layout-widgets.ts';
import { pickColumns } from './table.ts';
import type { ListColumn } from './table.ts';
import { dateTag } from './when.ts';

export type LoanListRow = {
  id: string;
  loan_number: string | null;
  borrower_company_id: string | null;
  legal_name: string | null;
  product: string;
  original_amount_cents: number;
  current_balance_cents: number | null;
  balance_as_of: string | null;
  rate_bps: number | null;
  maturity_on: string | null;
  status: string;
  officer_name: string | null;
};

export const STATUS_TONES: Record<string, Tone> = {
  pending: 'info',
  booked: 'good',
  paid_off: 'neutral',
  charged_off: 'bad',
};

export function statusPill(status: string): SafeHtml {
  return pill(words(status), STATUS_TONES[status] ?? 'neutral');
}

export function unlinkedPill(): SafeHtml {
  return pill('Borrower not linked', 'warn');
}

/** The balance on record, or the original amount while none has been entered. */
export function outstanding(loan: LoanListRow): number {
  return loan.current_balance_cents ?? loan.original_amount_cents;
}

function dollars(cents: number | null): string {
  return cents === null ? '' : (cents / 100).toFixed(2);
}

/**
 * The borrower, linked; a loan without one says so, and for someone who may fix it the pill opens
 * the loan with its "Link borrower company" form already unfolded.
 */
function borrowerCell(loan: LoanListRow, canWrite: boolean): SafeHtml {
  if (loan.borrower_company_id !== null) {
    return html`<a href="${companyPath(loan.borrower_company_id)}">${loan.legal_name}</a>`;
  }
  if (!canWrite) {
    return unlinkedPill();
  }
  const fix = `${loanPath(loan.id)}?add=link-borrower#link-borrower`;
  return html`<a class="pill-link" href="${fix}">${unlinkedPill()}</a>`;
}

const plain = (text: string) => html`<td>${text}</td>`;
const rateText = (loan: LoanListRow) => (loan.rate_bps === null ? '' : formatRate(loan.rate_bps));

const money = (cents: (loan: LoanListRow) => number | null) => (loan: LoanListRow) => {
  const amount = cents(loan);
  return plain(amount === null ? '' : formatCents(amount));
};

/** Officer and status, after maturity. */
const TAIL_COLUMNS: ListColumn<LoanListRow>[] = [
  {
    key: 'officer',
    heading: 'Officer',
    sort: 'officer',
    cell: (loan) => plain(loan.officer_name ?? ''),
    csv: (loan) => loan.officer_name,
  },
  {
    key: 'status',
    heading: 'Status',
    sort: 'status',
    cell: (loan) => html`<td>${statusPill(loan.status)}</td>`,
    csv: (loan) => loan.status,
  },
];

/** The columns off by default. */
const MORE_COLUMNS: ListColumn<LoanListRow>[] = [
  {
    key: 'original',
    heading: 'Original amount',
    sort: 'original',
    numeric: true,
    cell: money((loan) => loan.original_amount_cents),
    csv: (loan) => dollars(loan.original_amount_cents),
  },
  {
    key: 'balanceAsOf',
    heading: 'Balance as of',
    sort: 'balanceAsOf',
    cell: (loan) => html`<td>${dateTag(loan.balance_as_of)}</td>`,
    csv: (loan) => loan.balance_as_of,
  },
];

/** Every column the loans list can draw, in its order; see LIST_COLUMNS.loans. */
function loanColumns(canWrite: boolean): ListColumn<LoanListRow>[] {
  return [
    {
      key: 'loan',
      heading: 'Loan',
      sort: 'loan',
      cell: (loan) =>
        html`<td>
          <a class="record-identity" href="${loanPath(loan.id)}"
            >${loan.loan_number ?? 'No number'}</a
          >
        </td>`,
      csv: (loan) => loan.loan_number,
    },
    {
      key: 'borrower',
      heading: 'Borrower',
      sort: 'borrower',
      cell: (loan) => html`<td>${borrowerCell(loan, canWrite)}</td>`,
      csv: (loan) => loan.legal_name ?? '',
    },
    {
      key: 'product',
      heading: 'Product',
      sort: 'product',
      cell: (loan) => plain(labelOf(PRODUCTS, loan.product)),
      csv: (loan) => labelOf(PRODUCTS, loan.product),
    },
    {
      key: 'balance',
      heading: 'Balance',
      sort: 'balance',
      numeric: true,
      cell: money(outstanding),
      csv: (loan) => dollars(loan.current_balance_cents),
    },
    {
      key: 'rate',
      heading: 'Rate',
      sort: 'rate',
      numeric: true,
      cell: (loan) => plain(rateText(loan)),
      csv: rateText,
    },
    {
      key: 'maturity',
      heading: 'Maturity',
      sort: 'maturity',
      cell: (loan) => html`<td>${dateTag(loan.maturity_on)}</td>`,
      csv: (loan) => loan.maturity_on,
    },
    ...TAIL_COLUMNS,
    ...MORE_COLUMNS,
  ];
}

/** The loans list's columns for this address. */
export function loanListColumns(db: DatabaseSync, params: URLSearchParams, canWrite: boolean) {
  const custom = customColumns<LoanListRow>(db, listColumnFields(db, 'loan'));
  const offers = columnOffers('loans', customOffers(custom));
  const keys = columnKeys('loans', params, offers);
  return { offers, keys, shown: pickColumns([...loanColumns(canWrite), ...custom], keys, 'loan') };
}
