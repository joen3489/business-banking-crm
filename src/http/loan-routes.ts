import { configuredToday } from '../dates.ts';
import { SIGHT_CHECKED, requireVisible } from '../auth/scope.ts';
import { sightOf } from '../auth/sight.ts';
import { AppError } from '../errors.ts';
import { page, redirect, runForm } from './forms.ts';
import { listParams, withParams } from './list-defaults.ts';
import type { FieldSpec } from './forms.ts';
import { customCreateInput } from './custom-form.ts';
import { CREATE_SPEC, TERM_SPEC, UPDATE_SPEC } from './pages/loan-forms.ts';
import { loansCsv, loansPage } from './pages/loan-list.ts';
import { loanNewPage } from './pages/loan-new.ts';
import { loanRecordPage } from './pages/loan-record.ts';
import { loanPath } from './paths.ts';
import { roleMayAccess } from './router.ts';
import type { Route, RouteContext } from './router.ts';

const mayWrite = (context: RouteContext) => roleMayAccess('writer', context.actor.role);

/** The loan page saying what was just done (`?saved=<notice>`). */
function savedAt(loanId: string, notice: string): string {
  return `${loanPath(loanId)}?saved=${notice}`;
}

/** A POST that runs a command on the loan in the path and returns to its page with a notice. */
function loanAction(command: string, spec: FieldSpec, notice = 'log') {
  return async (context: RouteContext) => {
    const id = context.params.id ?? '';
    await runForm(context, command, spec, { id });
    return redirect(savedAt(id, notice));
  };
}

async function addGuarantor(context: RouteContext) {
  const loanId = context.params.id ?? '';
  const spec = {
    contactId: 'text',
    companyId: 'text',
    guarantee: 'text',
    limitCents: 'dollars',
  } as const;
  await runForm(context, 'loanGuarantor.add', spec, { loanId });
  return redirect(savedAt(loanId, 'guarantor'));
}

async function removeGuarantor(context: RouteContext) {
  const loanId = context.params.id ?? '';
  const id = context.params.guarantorId ?? '';
  requireVisible(context.db, sightOf(context.db, context.actor), 'loans', loanId, 'Loan');
  const owned = context.db
    .prepare(`SELECT ${SIGHT_CHECKED} 1 FROM loan_guarantors WHERE id = ? AND loan_id = ?`)
    .get(id, loanId);
  if (!owned) {
    throw new AppError(404, 'Guarantor not found');
  }
  await runForm(context, 'loanGuarantor.remove', {}, { id });
  return redirect(savedAt(loanId, 'unguaranteed'));
}

export const loanRoutes: Route[] = [
  {
    method: 'GET',
    pattern: '/loans',
    handler: (context) =>
      page(
        loansPage(
          context.db,
          context.actor,
          withParams(context.url, listParams(context, 'loans', 'officer')),
          configuredToday(),
          mayWrite(context),
        ),
      ),
  },
  {
    method: 'GET',
    pattern: '/loans.csv',
    handler: (context) => loansCsv(context.db, context.actor, context.url, configuredToday()),
  },
  {
    method: 'GET',
    pattern: '/loans/new',
    access: 'writer',
    handler: (context) => page(loanNewPage(context.db, context.actor, context.url)),
  },
  {
    method: 'POST',
    pattern: '/loans',
    access: 'writer',
    handler: async (context) => {
      const created = await runForm(
        context,
        'loan.create',
        CREATE_SPEC,
        await customCreateInput(context, 'loan'),
      );
      return redirect(loanPath(created.id));
    },
  },
  {
    method: 'POST',
    pattern: '/loans/book/:dealId',
    access: 'writer',
    handler: async (context) => {
      const dealId = context.params.dealId ?? '';
      const booked = await runForm(context, 'loan.bookFromDeal', TERM_SPEC, {
        dealId,
        ...(await customCreateInput(context, 'loan')),
      });
      return redirect(loanPath(booked.id));
    },
  },
  {
    method: 'GET',
    pattern: '/loans/:id',
    handler: (context) =>
      page(
        loanRecordPage(
          context.db,
          context.actor,
          context.params.id ?? '',
          configuredToday(),
          mayWrite(context),
        ),
      ),
  },
  {
    method: 'POST',
    pattern: '/loans/:id/edit',
    access: 'writer',
    handler: loanAction('loan.update', UPDATE_SPEC),
  },
  {
    method: 'POST',
    pattern: '/loans/:id/balance',
    access: 'writer',
    handler: loanAction(
      'loan.updateBalance',
      {
        currentBalanceCents: 'dollars',
        balanceAsOf: 'text',
      },
      'balance',
    ),
  },
  {
    method: 'POST',
    pattern: '/loans/:id/link-borrower',
    access: 'writer',
    handler: loanAction('loan.linkBorrower', { borrowerCompanyId: 'text' }),
  },
  {
    method: 'POST',
    pattern: '/loans/:id/close',
    access: 'writer',
    handler: loanAction('loan.close', { status: 'text', closedOn: 'text' }, 'closed'),
  },
  { method: 'POST', pattern: '/loans/:id/guarantors', access: 'writer', handler: addGuarantor },
  {
    method: 'POST',
    pattern: '/loans/:id/guarantors/:guarantorId/remove',
    access: 'writer',
    handler: removeGuarantor,
  },
];
