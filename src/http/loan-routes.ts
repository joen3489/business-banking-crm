import { configuredToday } from '../dates.ts';
import { teamDefaultRedirect } from './list-defaults.ts';
import { SIGHT_CHECKED, requireVisible } from '../auth/scope.ts';
import { sightOf } from '../auth/sight.ts';
import { AppError } from '../errors.ts';
import { page, readForm, redirect, runForm } from './forms.ts';
import { listParams, withParams } from './list-defaults.ts';
import type { FieldSpec } from './forms.ts';
import { customCreateInput } from './custom-form.ts';
import { CREATE_SPEC, TERM_SPEC, UPDATE_SPEC } from './pages/loan-forms.ts';
import { loansCsv, loansPage } from './pages/loan-list.ts';
import { loanNewPage } from './pages/loan-new.ts';
import { loanRecordPage } from './pages/loan-record.ts';
import { loanSettingsPage } from './pages/loan-settings.ts';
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

const TICKLER_SPEC = { kind: 'text', frequency: 'text', nextDueOn: 'text', note: 'text' } as const;

async function addTickler(context: RouteContext) {
  const loanId = context.params.id ?? '';
  await runForm(context, 'loanTickler.add', TICKLER_SPEC, { loanId });
  return redirect(`${savedAt(loanId, 'tickler')}#sec-ticklers`);
}

/** Receive, update or remove one of the loan's ticklers; a tickler of another loan is a 404. */
function ticklerAction(command: string, spec: FieldSpec, notice: string) {
  return async (context: RouteContext) => {
    const loanId = context.params.id ?? '';
    const id = context.params.ticklerId ?? '';
    requireVisible(context.db, sightOf(context.db, context.actor), 'loans', loanId, 'Loan');
    const owned = context.db
      .prepare(`SELECT ${SIGHT_CHECKED} 1 FROM loan_ticklers WHERE id = ? AND loan_id = ?`)
      .get(id, loanId);
    if (!owned) {
      throw new AppError(404, 'Tickler not found');
    }
    await runForm(context, command, spec, { id });
    return redirect(`${savedAt(loanId, notice)}#sec-ticklers`);
  };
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
    pattern: '/admin/loans',
    access: 'manager',
    handler: (context) => page(loanSettingsPage(context.db)),
  },
  {
    method: 'POST',
    pattern: '/admin/loans',
    access: 'manager',
    handler: async (context) => {
      const spec = { renewalLookaheadDays: 'int' } as const;
      await runForm(context, 'loanSettings.update', spec, { id: 'main' });
      return redirect('/admin/loans?saved=loan-settings');
    },
  },
  {
    method: 'GET',
    pattern: '/loans',
    handler: (context) =>
      teamDefaultRedirect(context, 'loans') ??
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
      // The plain form always names a borrower, so key dates and ticklers have a company; imports may not.
      if (!(await readForm(context)).get('borrowerCompanyId')) {
        throw new AppError(400, 'Choose the borrower company.');
      }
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
    handler: loanAction(
      'loan.close',
      { status: 'text', closedOn: 'text', renewalOutcome: 'text' },
      'closed',
    ),
  },
  { method: 'POST', pattern: '/loans/:id/guarantors', access: 'writer', handler: addGuarantor },
  { method: 'POST', pattern: '/loans/:id/ticklers', access: 'writer', handler: addTickler },
  {
    method: 'POST',
    pattern: '/loans/:id/ticklers/:ticklerId/receive',
    access: 'writer',
    handler: ticklerAction('loanTickler.receive', { receivedOn: 'text' }, 'received'),
  },
  {
    method: 'POST',
    pattern: '/loans/:id/ticklers/:ticklerId/update',
    access: 'writer',
    handler: ticklerAction('loanTickler.update', TICKLER_SPEC, 'log'),
  },
  {
    method: 'POST',
    pattern: '/loans/:id/ticklers/:ticklerId/remove',
    access: 'writer',
    handler: ticklerAction('loanTickler.remove', {}, 'unticklered'),
  },
  {
    method: 'POST',
    pattern: '/loans/:id/guarantors/:guarantorId/remove',
    access: 'writer',
    handler: removeGuarantor,
  },
];
