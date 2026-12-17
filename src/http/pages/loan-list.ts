import { rememberField } from '../list-defaults.ts';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { visibleSql } from '../../auth/scope.ts';
import { sightOf } from '../../auth/sight.ts';
import { PRODUCTS, labelOf } from '../../domain/vocab.ts';
import { addDays } from '../../domain/key-dates.ts';
import { formatCents, formatRate } from '../../money.ts';
import { applyCustomFilters } from '../../domain/custom-filters.ts';
import { companyPath, loanPath } from '../paths.ts';
import {
  customFilterInputs,
  listColumnCells,
  listColumnFields,
  listColumnHeaders,
  listColumnValues,
} from './custom-list.ts';

import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { csvButton, listCard, pageHeader, pill, statTiles, words } from './layout-widgets.ts';
import type { Tone } from './layout-widgets.ts';
import { pageOf, pager, csvQuery } from './paging.ts';
import { readSort, sortRows } from './sorting.ts';
import type { SortColumns, SortState } from './sorting.ts';
import {
  csvResult,
  filterActions,
  selectField,
  table,
  userOptions,
  vocabOptions,
} from './widgets.ts';
import type { Option } from './widgets.ts';
import type { RouteResult } from '../router.ts';
import { dateTag } from './when.ts';
import { savedViewBar } from './saved-view-tabs.ts';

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

export type LoanFilters = {
  status: string;
  product: string;
  officer: string;
  maturingWithin: number | null;
  unlinked: boolean;
};

const STATUS_FILTERS: Option[] = [
  ['active', 'Active (pending and booked)'],
  ['pending', 'Pending'],
  ['booked', 'Booked'],
  ['paid_off', 'Paid off'],
  ['charged_off', 'Charged off'],
  ['all', 'All'],
];

const MATURITY_WINDOWS = [30, 60, 90, 180, 365];

export function loanFilters(params: URLSearchParams): LoanFilters {
  const status = params.get('status') ?? 'active';
  const within = Number(params.get('maturingWithin'));
  return {
    status: STATUS_FILTERS.some(([value]) => value === status) ? status : 'active',
    product: params.get('product') ?? '',
    officer: params.get('officer') ?? '',
    maturingWithin: MATURITY_WINDOWS.includes(within) ? within : null,
    unlinked: params.get('borrower') === 'unlinked',
  };
}

function whereClause(db: DatabaseSync, filters: LoanFilters, actor: Actor, today: string) {
  const clauses: string[] = [visibleSql(sightOf(db, actor), 'loans', 'l')];
  const params: string[] = [];
  if (filters.status === 'active') {
    clauses.push("l.status IN ('pending', 'booked')");
  } else if (filters.status !== 'all') {
    clauses.push('l.status = ?');
    params.push(filters.status);
  }
  if (filters.product) {
    clauses.push('l.product = ?');
    params.push(filters.product);
  }
  if (filters.officer) {
    clauses.push('l.officer_id = ?');
    params.push(filters.officer === 'mine' ? actor.id : filters.officer);
  }
  if (filters.unlinked) {
    clauses.push('l.borrower_company_id IS NULL');
  }
  if (filters.maturingWithin !== null) {
    clauses.push('l.maturity_on BETWEEN ? AND ?');
    params.push(today, addDays(today, filters.maturingWithin));
  }
  return { sql: `WHERE ${clauses.join(' AND ')}`, params };
}

export function listLoans(
  db: DatabaseSync,
  filters: LoanFilters,
  actor: Actor,
  today: string,
): LoanListRow[] {
  const where = whereClause(db, filters, actor, today);
  return db
    .prepare(
      `SELECT l.id, l.loan_number, l.borrower_company_id, c.legal_name, l.product,
              l.original_amount_cents, l.current_balance_cents, l.balance_as_of, l.rate_bps,
              l.maturity_on, l.status, u.display_name AS officer_name
       FROM loans l
       LEFT JOIN companies c ON c.id = l.borrower_company_id
       LEFT JOIN users u ON u.id = l.officer_id
       ${where.sql}
       ORDER BY l.maturity_on IS NULL, l.maturity_on, l.loan_number, l.id`,
    )
    .all(...where.params) as LoanListRow[];
}

/** The balance on record, or the original amount while none has been entered. */
export function outstanding(loan: LoanListRow): number {
  return loan.current_balance_cents ?? loan.original_amount_cents;
}

function borrowerCell(loan: LoanListRow): SafeHtml {
  if (loan.borrower_company_id === null) {
    return unlinkedPill();
  }
  return html`<a href="${companyPath(loan.borrower_company_id)}">${loan.legal_name}</a>`;
}

/** The sort keys of the loans list; the default is maturity, soonest first. */
export const LOAN_SORT: SortColumns<LoanListRow> = {
  loan: (loan) => loan.loan_number,
  borrower: (loan) => loan.legal_name,
  product: (loan) => labelOf(PRODUCTS, loan.product),
  balance: (loan) => outstanding(loan),
  rate: (loan) => loan.rate_bps,
  maturity: (loan) => loan.maturity_on,
  officer: (loan) => loan.officer_name,
  status: (loan) => loan.status,
};

export const LOAN_DEFAULT_SORT: SortState = { key: 'maturity', dir: 'asc' };

const LOAN_HEADINGS: Array<[string, string]> = [
  ['Loan', 'loan'],
  ['Borrower', 'borrower'],
  ['Product', 'product'],
  ['Balance', 'balance'],
  ['Rate', 'rate'],
  ['Maturity', 'maturity'],
  ['Officer', 'officer'],
  ['Status', 'status'],
];

function loanRow(loan: LoanListRow, extra: string[]): SafeHtml {
  return html`<tr>
    <td>
      <a class="record-identity" href="${loanPath(loan.id)}">${loan.loan_number ?? 'No number'}</a>
    </td>
    <td>${borrowerCell(loan)}</td>
    <td>${labelOf(PRODUCTS, loan.product)}</td>
    <td>${formatCents(outstanding(loan))}</td>
    <td>${loan.rate_bps === null ? '' : formatRate(loan.rate_bps)}</td>
    <td>${dateTag(loan.maturity_on)}</td>
    <td>${loan.officer_name ?? ''}</td>
    <td>${statusPill(loan.status)}</td>
    ${listColumnCells(extra)}
  </tr>`;
}

function officerOptions(db: DatabaseSync): Option[] {
  return [['mine', 'Mine'], ...userOptions(db)];
}

function filterForm(db: DatabaseSync, filters: LoanFilters, params: URLSearchParams): SafeHtml {
  const windows: Option[] = MATURITY_WINDOWS.map((days) => [String(days), `Within ${days} days`]);
  return html`<form class="filters" method="get" action="/loans">
    ${rememberField} ${selectField('Status', 'status', STATUS_FILTERS, filters.status)}
    ${selectField('Product', 'product', vocabOptions(PRODUCTS), filters.product, 'All products')}
    ${selectField('Officer', 'officer', officerOptions(db), filters.officer, 'Everyone')}
    ${selectField('Borrower', 'borrower', [['unlinked', 'Not linked']], filters.unlinked ? 'unlinked' : '', 'Any')}
    ${selectField('Maturing', 'maturingWithin', windows, String(filters.maturingWithin ?? ''), 'Any time')}
    ${customFilterInputs(db, 'loan', params)} ${filterActions()}
  </form>`;
}

export function loanTotals(loans: LoanListRow[]): { original: number; outstanding: number } {
  return {
    original: loans.reduce((sum, loan) => sum + loan.original_amount_cents, 0),
    outstanding: loans.reduce((sum, loan) => sum + outstanding(loan), 0),
  };
}

export function loansPage(
  db: DatabaseSync,
  actor: Actor,
  url: URL,
  today: string,
  canWrite: boolean,
): SafeHtml {
  const filters = loanFilters(url.searchParams);
  const found = listLoans(db, filters, actor, today);
  const current = readSort(url.searchParams, LOAN_SORT, LOAN_DEFAULT_SORT);
  const loans = sortRows(
    applyCustomFilters(db, 'loan', url.searchParams, found),
    LOAN_SORT,
    current,
  );
  const totals = loanTotals(loans);
  const csv = csvButton(`/loans.csv${csvQuery(url.searchParams)}`);
  const slice = pageOf(loans, url.searchParams);
  const add = canWrite ? html`<a class="button primary" href="/loans/new">New loan</a>` : '';
  const columns = listColumnFields(db, 'loan');
  const columnTexts = listColumnValues(db, columns);
  const headers = [...LOAN_HEADINGS.map(([heading]) => heading), ...listColumnHeaders(columns)];
  const sort = {
    current,
    params: url.searchParams,
    keys: LOAN_HEADINGS.map(([, key]) => key),
  };
  return layout(
    'Loans',
    html`${pageHeader('Loans', undefined, [csv, html`${add}`])} ${savedViewBar(db, actor, 'loans')}
    ${statTiles([
      { label: 'Loans', value: loans.length },
      { label: 'Original amount', value: formatCents(totals.original) },
      {
        label: 'Outstanding',
        value: formatCents(totals.outstanding),
        note: 'Balance, else original',
      },
    ])}
    ${listCard(
      html`${table(
        headers,
        slice.rows.map((loan) => loanRow(loan, columnTexts(loan.id))),
        'No loans match.',
        [4, 5],
        [],
        { sort },
      )}${pager(slice, url.searchParams)}`,
      filterForm(db, filters, url.searchParams),
    )}`,
  );
}

function dollars(cents: number | null): string {
  return cents === null ? '' : (cents / 100).toFixed(2);
}

export function loansCsv(db: DatabaseSync, actor: Actor, url: URL, today: string): RouteResult {
  const found = listLoans(db, loanFilters(url.searchParams), actor, today);
  const loans = applyCustomFilters(db, 'loan', url.searchParams, found);
  const columns = listColumnFields(db, 'loan');
  const columnTexts = listColumnValues(db, columns, true);
  const header = [
    'Loan number',
    'Borrower',
    'Product',
    'Status',
    'Original amount',
    'Current balance',
    'Balance as of',
    'Rate',
    'Maturity',
    'Officer',
    ...listColumnHeaders(columns),
  ];
  const rows = loans.map((loan) => [
    loan.loan_number,
    loan.legal_name ?? '',
    labelOf(PRODUCTS, loan.product),
    loan.status,
    dollars(loan.original_amount_cents),
    dollars(loan.current_balance_cents),
    loan.balance_as_of,
    loan.rate_bps === null ? '' : formatRate(loan.rate_bps),
    loan.maturity_on,
    loan.officer_name,
    ...columnTexts(loan.id),
  ]);
  return csvResult('loans.csv', [header, ...rows]);
}
