import { rememberField } from '../list-defaults.ts';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { visibleSql } from '../../auth/scope.ts';
import { sightOf } from '../../auth/sight.ts';
import { PRODUCTS, labelOf } from '../../domain/vocab.ts';
import { addDays } from '../../domain/key-dates.ts';
import { formatCents, formatRate } from '../../money.ts';
import { applyCustomFilters } from '../../domain/custom-filters.ts';
import {
  customFilterInputs,
  listColumnFields,
  listColumnHeaders,
  listColumnValues,
} from './custom-list.ts';

import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { csvButton, listCard, pageHeader, statTiles } from './layout-widgets.ts';
import { pageOf, pager, csvQuery } from './paging.ts';
import { readSort, sortRows } from './sorting.ts';
import type { SortColumns, SortState } from './sorting.ts';
import { csvResult, filterActions, selectField, userOptions, vocabOptions } from './widgets.ts';
import type { Option } from './widgets.ts';
import type { RouteResult } from '../router.ts';
import { savedViewBar } from './saved-view-tabs.ts';

import { loanListColumns, outstanding } from './loan-list-columns.ts';
import type { LoanListRow } from './loan-list-columns.ts';
import { columnChooser, columnsChosen } from './column-chooser.ts';
import { chosenCsvRows, columnTable } from './table.ts';

export { STATUS_TONES, outstanding, statusPill, unlinkedPill } from './loan-list-columns.ts';
export type { LoanListRow } from './loan-list-columns.ts';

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
  original: (loan) => loan.original_amount_cents,
  balanceAsOf: (loan) => loan.balance_as_of,
};

export const LOAN_DEFAULT_SORT: SortState = { key: 'maturity', dir: 'asc' };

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
  const columns = loanListColumns(db, url.searchParams, canWrite);
  const chooser = columnChooser('/loans', url.searchParams, columns.offers, columns.keys);
  return layout(
    'Loans',
    html`${pageHeader('Loans', undefined, [csv, html`${add}`])}
    ${savedViewBar(db, actor, 'loans', chooser)}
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
      html`${columnTable(columns.shown, slice.rows, {
        emptyText: 'No loans match.',
        sort: { current, params: url.searchParams },
      })}${pager(slice, url.searchParams)}`,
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
  if (columnsChosen('loans', url.searchParams)) {
    const { shown } = loanListColumns(db, url.searchParams, false);
    return csvResult('loans.csv', chosenCsvRows(shown, loans));
  }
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
