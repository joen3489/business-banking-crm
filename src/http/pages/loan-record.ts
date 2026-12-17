import { starButton } from '../favorites.ts';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { requireVisible, visibleSql } from '../../auth/scope.ts';
import { sightOf } from '../../auth/sight.ts';
import { COLLATERAL_TYPES, PAYMENT_FREQUENCIES, PRODUCTS, labelOf } from '../../domain/vocab.ts';
import { formatCents, formatRate } from '../../money.ts';
import { html, layout, registerSavedNotice } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath, dealPath, loanPath } from '../paths.ts';
import { loanChangesPanel } from './record-changes.ts';
import { drawSlots, layoutSections, named } from './record-sections.ts';
import type { Slot } from './record-sections.ts';
import { loanTasksPanel } from './task-panels.ts';
import { loanTimelinePanel } from './timeline.ts';
import { loanDateValue } from './loan-dates.ts';
import { loanBar, loanHeader } from './loan-header.ts';
import { borrowerEmail, borrowerMemberLink, loanPeople, loanPeopleCard } from './loan-people.ts';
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
  loanMoney,
  panel,
  recordColumns,
  recordTitle,
  summaryList,
} from './record-layout.ts';
import { companyOptions, dateField, moneyField, postForm, selectField } from './widgets.ts';
import type { Option } from './widgets.ts';
import { tableauMarker } from './loan-tableau.ts';
import { guarantorsCard } from './loan-guarantors.ts';
import { ticklersCard } from './loan-ticklers.ts';
import { renewalLine } from './key-dates.ts';
import { renewalsOf } from '../../domain/renewals.ts';
import type { Renewal } from '../../domain/renewals.ts';

export type LoanRecord = LoanFormValues & {
  id: string;
  title: string;
  borrower_company_id: string | null;
  legal_name: string | null;
  deal_id: string | null;
  deal_name: string | null;
  current_balance_cents: number | null;
  balance_as_of: string | null;
  status: string;
  closed_on: string | null;
  renewal_outcome: string | null;
  officer_name: string | null;
  version: number;
};

const RENEWAL_OUTCOMES: Option[] = [
  ['renewed', 'Renewed'],
  ['paid_off', 'Paid off'],
  ['other_lender', 'Moved to another lender'],
  ['other', 'Other'],
];

registerSavedNotice('balance', () => html`<p class="notice" role="status">Balance updated.</p>`);
registerSavedNotice('closed', () => html`<p class="notice" role="status">Loan closed.</p>`);
registerSavedNotice('guarantor', () => html`<p class="notice" role="status">Guarantor added.</p>`);
registerSavedNotice(
  'unguaranteed',
  () => html`<p class="notice" role="status">Guarantor removed.</p>`,
);

const sections = {
  tasks: { id: 'tasks', label: 'Tasks', nav: true },
  timeline: { id: 'timeline', label: 'Timeline', nav: true },
  changes: { id: 'changes', label: 'Changes', nav: true, fold: 'auto' },
} as const;
named(sections.tasks, loanTasksPanel);
named(sections.timeline, loanTimelinePanel);
named(sections.changes, loanChangesPanel);

type PageOptions = { today: string; writable: boolean; renewal: Renewal | undefined };

/** The loan with its borrower, officer and (visible) deal; a loan outside the viewer's sight is a 404. */
function loadLoan(db: DatabaseSync, actor: Actor, id: string): LoanRecord {
  const sight = sightOf(db, actor);
  requireVisible(db, sight, 'loans', id, 'Loan');
  const loan = db
    .prepare(
      `SELECT l.*, c.legal_name, d.name AS deal_name, u.display_name AS officer_name
       FROM loans l
       LEFT JOIN companies c ON c.id = l.borrower_company_id
       LEFT JOIN deals d ON d.id = l.deal_id AND ${visibleSql(sight, 'deals', 'd')}
       LEFT JOIN users u ON u.id = l.officer_id
       WHERE l.id = ?`,
    )
    .get(id) as Omit<LoanRecord, 'title'>;
  const title = loan.loan_number
    ? `Loan ${loan.loan_number}`
    : `Loan for ${loan.legal_name ?? 'an unlinked borrower'}`;
  return { ...loan, title };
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

/** The balance figure, with the folded "Update balance" form beside it on an open loan. */
function balanceValue(loan: LoanRecord, options: PageOptions): SafeHtml {
  const balance = loan.current_balance_cents;
  const asOf = loan.balance_as_of ? ` as of ${longDate(loan.balance_as_of)}` : '';
  const figure = balance === null ? 'Not entered' : `${formatCents(balance)}${asOf}`;
  if (!options.writable || loan.closed_on !== null) {
    return html`${figure}`;
  }
  const action = loanPath(loan.id, '/balance');
  const form = postForm(
    action,
    'Save balance',
    [
      moneyField('Current balance', 'currentBalanceDollars', balance, true),
      dateField('As of', 'balanceAsOf', loan.balance_as_of ?? options.today, true),
    ],
    loan.version,
  );
  const fold = addDetails({
    id: 'balance',
    summary: 'Update balance',
    formAction: action,
    body: form,
  });
  return html`${figure}
    <div class="loan-date-actions">${fold}</div>`;
}

function summary(loan: LoanRecord, marker: SafeHtml | '', options: PageOptions): SafeHtml {
  const guaranty = loan.sba_guaranty_bps ? formatRate(loan.sba_guaranty_bps) : '';
  return card(
    'Summary',
    html`${marker}
      <div class="loan-summary">
        ${summaryList([
          { label: 'Product', value: labelOf(PRODUCTS, loan.product ?? null) },
          { label: 'Original amount', value: loanMoney(loan.original_amount_cents) },
          { label: 'Current balance', value: balanceValue(loan, options), strong: true },
          { label: 'Rate', value: rateText(loan) },
          { label: 'Originated', value: longDate(loan.originated_on ?? null) },
          { label: 'Matures', value: loanDateValue(loan, 'maturity', loan.maturity_on, options) },
          { label: 'Renewal', value: renewalValue(loan, options) },
          {
            label: 'Payments',
            value: labelOf(PAYMENT_FREQUENCIES, loan.payment_frequency ?? null),
          },
          { label: 'SBA guaranty', value: guaranty },
          {
            label: 'Next annual review',
            value: loanDateValue(loan, 'review', loan.next_review_on, options),
          },
          { label: 'Closed', value: longDate(loan.closed_on) },
          { label: 'Collateral', value: loan.collateral ?? '' },
          {
            label: 'Collateral type',
            value: labelOf(COLLATERAL_TYPES, loan.collateral_type ?? null),
          },
          { label: 'Participation', value: participationText(loan) },
        ])}
      </div>`,
  );
}

/** "Participation sold, our share 60.00%", or blank for a whole loan. */
export function participationText(loan: LoanFormValues): string {
  if (!loan.participation || !loan.participation_share_bps) {
    return '';
  }
  const share = formatRate(loan.participation_share_bps);
  return `Participation ${loan.participation}, our share ${share}`;
}

/** Open and maturing: where its renewal stands. Closed: what became of it. */
function renewalValue(loan: LoanRecord, options: PageOptions): SafeHtml | string {
  if (loan.closed_on !== null) {
    return RENEWAL_OUTCOMES.find(([key]) => key === loan.renewal_outcome)?.[1] ?? '';
  }
  return loan.maturity_on ? renewalLine(options.renewal) : '';
}

function closeForm(loan: LoanRecord, today: string): SafeHtml {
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
      selectField('What became of it', 'renewalOutcome', RENEWAL_OUTCOMES, '', 'Not recorded'),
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

/** Edit, then Close this loan under it; a closed loan or a reader gets neither. */
function editForms(db: DatabaseSync, actor: Actor, loan: LoanRecord, today: string) {
  const action = loanPath(loan.id, '/edit');
  const edit = addDetails({
    id: 'edit',
    summary: 'Edit loan',
    formAction: action,
    body: postForm(
      action,
      'Save loan',
      loanFormFields(db, loan, '', false, seenUserOptionsFor(db, actor)),
      loan.version,
    ),
  });
  return html`${edit}${closeForm(loan, today)}`;
}

function sidePanel(db: DatabaseSync, actor: Actor, loan: LoanRecord, options: PageOptions) {
  const open = loan.closed_on === null;
  const edit = options.writable && open ? editForms(db, actor, loan, options.today) : '';
  const link =
    options.writable && loan.borrower_company_id === null ? linkBorrowerCard(db, loan) : '';
  const deal =
    loan.deal_id && loan.deal_name !== null
      ? html`<p>Booked from <a href="${dealPath(loan.deal_id)}">${loan.deal_name}</a></p>`
      : '';
  return panel(
    html`<h2>Details</h2>
      <p>Borrower: ${borrowerLink(loan)}</p>
      ${link} ${borrowerMemberLink(db, loan.borrower_company_id)}
      <p>Officer: ${loan.officer_name ?? 'Unassigned'}</p>
      ${deal} ${edit}`,
  );
}

/** Summary and guarantors, then the registered loan panels; the section bar links each one. */
function mainSections(db: DatabaseSync, actor: Actor, loan: LoanRecord, options: PageOptions) {
  const slots: Slot[] = [
    {
      info: { id: 'summary', label: 'Summary', nav: true },
      out: summary(loan, tableauMarker(db, actor, loan.id), options),
    },
    {
      info: { id: 'guarantors', label: 'Guarantors', nav: true },
      out: guarantorsCard(db, loan.id, options.writable),
    },
    {
      info: { id: 'ticklers', label: 'Ticklers', nav: true },
      out: ticklersCard(db, {
        loanId: loan.id,
        today: options.today,
        writable: options.writable && loan.closed_on === null,
      }),
    },
    ...drawSlots(db, actor, loan.id, {}, [...loanPanels, loanChangesPanel]),
  ];
  return layoutSections(slots, {});
}

export function loanRecordPage(
  db: DatabaseSync,
  actor: Actor,
  id: string,
  today: string,
  writable: boolean,
): SafeHtml {
  const loan = loadLoan(db, actor, id);
  const renewal = renewalsOf(db, sightOf(db, actor), [loan.id]).get(loan.id);
  const options = { today, writable, renewal };
  const people = loanPeople(db, loan);
  const { nav, body } = mainSections(db, actor, loan, options);
  const side = html`${sidePanel(db, actor, loan, options)}${loanPeopleCard(people)}
  ${customDetailsCard(db, actor, 'loan', loan.id)}`;
  return layout(
    recordTitle('Loan', loan.title),
    html`${loanHeader(
      loan,
      borrowerLink(loan),
      html`${statusPill(loan.status)}${starButton(db, actor, 'loan', loan.id)}`,
    )}
    ${loanBar(loan, writable, borrowerEmail(people))} ${nav} ${recordColumns(body, side)}`,
  );
}
