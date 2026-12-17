import { canSee, requireVisible } from '../auth/scope.ts';
import { teamDefaultRedirect } from './list-defaults.ts';
import { sightOf } from '../auth/sight.ts';
import { listParams } from './list-defaults.ts';
import { page, readForm, redirect, runForm } from './forms.ts';
import type { FieldSpec } from './forms.ts';
import { customCreateInput } from './custom-form.ts';
import { emailExtras } from './email-routes.ts';
import { filesExtras } from './files-routes.ts';
import { AppError } from '../errors.ts';
import { LEAVES_SIGHT_CODE } from '../commands/deal-owner.ts';
import { confirmHandOffPage } from './pages/confirm-hand-off.ts';
import { csvResult } from './pages/widgets.ts';
import { dealClosePage, offersLoan } from './pages/deal-close.ts';
import type { CloseOutcome } from './pages/deal-close.ts';
import { dealPage } from './pages/deal-record.ts';
import { newDealPage, relationshipIdOf } from './pages/deal-forms.ts';
import { withSaved } from './return-to.ts';
import { TERMS_SPEC } from './pages/deal-terms.ts';
import { dealsCsvRows, dealsPage } from './pages/deals.ts';
import { dealPath } from './paths.ts';
import type { Route, RouteContext } from './router.ts';

const BOARD_ROOT = '/boards';

/** A board to return to after an action: a same-origin relative path under /boards, query allowed. */
export function isBoardPath(path: string): boolean {
  const underBoards = path === BOARD_ROOT || /^\/boards[/?]/.test(path);
  const unsafe =
    path.includes('//') ||
    path.includes('..') ||
    [...path].some((char) => char === '\\' || char.charCodeAt(0) < 32);
  return underBoards && !unsafe;
}

/** Where a deal action goes next: the board it came from, the board root for a bad path, else the deal. */
function afterAction(returnTo: string, dealId: string): string {
  if (returnTo === '') {
    return dealPath(dealId);
  }
  return isBoardPath(returnTo) ? returnTo : BOARD_ROOT;
}

/** A POST about one deal: run the command, then return to the deal. */
function dealAction(
  command: string,
  verb: string,
  spec: FieldSpec,
  access: Route['access'] = 'writer',
): Route {
  return {
    method: 'POST',
    pattern: `/deals/:id/${verb}`,
    access,
    handler: async (context: RouteContext) => {
      await runForm(context, command, spec, { id: context.params.id });
      const returnTo = (await readForm(context)).get('returnTo') ?? '';
      return redirect(afterAction(returnTo, context.params.id ?? ''));
    },
  };
}

/** A board move that says which stage it left leaves the marks the board's "Moved ... Undo" line reads. */
function withMoveMarks(path: string, dealId: string, fromStageId: string, version: number): string {
  if (!isBoardPath(path) || fromStageId === '') {
    return path;
  }
  const url = new URL(path, 'http://local');
  url.searchParams.set('moved', dealId);
  url.searchParams.set('from', fromStageId);
  url.searchParams.set('mv', String(version));
  return `${url.pathname}${url.search}`;
}

const moveRoute: Route = {
  method: 'POST',
  pattern: '/deals/:id/move',
  access: 'writer',
  handler: async (context: RouteContext) => {
    const id = context.params.id ?? '';
    const moved = await runForm(context, 'deal.move', { stageId: 'text' }, { id });
    const form = await readForm(context);
    const back = afterAction(form.get('returnTo') ?? '', id);
    if (back === dealPath(id)) {
      return redirect(`${back}?movedTo=${encodeURIComponent(form.get('stageId') ?? '')}`);
    }
    return redirect(withMoveMarks(back, id, form.get('fromStageId') ?? '', moved.version));
  },
};

/** The page a Win or Lose button opens: it shows the figures, and only its own form closes the deal. */
function closeConfirmation(outcome: CloseOutcome): Route {
  return {
    method: 'GET',
    pattern: `/deals/:id/${outcome}`,
    access: 'writer',
    handler: (context) => {
      const returnTo = context.url.searchParams.get('returnTo') ?? '';
      return page(
        dealClosePage(context.db, context.actor, context.params.id ?? '', outcome, returnTo),
      );
    },
  };
}

/** A win lands on the deal, which offers to book the loan from the deal's terms. */
const winRoute: Route = {
  method: 'POST',
  pattern: '/deals/:id/win',
  access: 'writer',
  handler: async (context: RouteContext) => {
    const id = context.params.id ?? '';
    await runForm(context, 'deal.win', { closedAmountCents: 'dollars', closedOn: 'text' }, { id });
    const deal = context.db.prepare('SELECT product FROM deals WHERE id = ?').get(id) as
      { product: string } | undefined;
    const loan = deal && offersLoan(context.db, deal.product) ? '&loan=1' : '';
    return redirect(`${dealPath(id)}?saved=won&deal=${encodeURIComponent(id)}${loan}`);
  },
};

const OWNER_FIELDS: FieldSpec = { ownerId: 'text', confirmLeavesSight: 'flag' };

/** Reassigning out of the actor's sight asks again first, and never lands on a deal that is now hidden. */
const ownerRoute: Route = {
  method: 'POST',
  pattern: '/deals/:id/owner',
  access: 'writer',
  handler: async (context: RouteContext) => {
    const id = context.params.id ?? '';
    try {
      await runForm(context, 'deal.setOwner', OWNER_FIELDS, { id });
    } catch (error) {
      if (error instanceof AppError && error.code === LEAVES_SIGHT_CODE) {
        const posted = await readForm(context);
        return page(
          confirmHandOffPage(`/deals/${encodeURIComponent(id)}/owner`, posted, dealPath(id)),
        );
      }
      throw error;
    }
    if (!canSee(context.db, sightOf(context.db, context.actor), 'deals', id)) {
      return redirect('/deals?handedOff=1');
    }
    const returnTo = (await readForm(context)).get('returnTo') ?? '';
    return redirect(afterAction(returnTo, id));
  },
};

const CREATE_FIELDS: FieldSpec = {
  companyId: 'text',
  pipelineId: 'text',
  name: 'text',
  product: 'text',
  requestedAmountCents: 'dollars',
  expectedCloseOn: 'text',
  ownerId: 'text',
  primaryContactId: 'text',
  referralSourceId: 'text',
  referredOn: 'text',
  renewsLoanId: 'text',
  relationshipDealId: 'text',
  ...TERMS_SPEC,
};

const UPDATE_FIELDS: FieldSpec = {
  name: 'text',
  product: 'text',
  expectedCloseOn: 'text',
  primaryContactId: 'text',
  referralSourceId: 'text',
  referredOn: 'text',
  amountCents: 'dollars',
  ...TERMS_SPEC,
  forecastCategory: 'text',
};

export const dealRoutes: Route[] = [
  {
    method: 'GET',
    pattern: '/deals',
    handler: (context) =>
      teamDefaultRedirect(context, 'deals') ??
      page(dealsPage(context.db, context.actor, listParams(context, 'deals', 'owner'))),
  },
  {
    method: 'GET',
    pattern: '/deals.csv',
    handler: (context) =>
      csvResult('deals.csv', dealsCsvRows(context.db, context.actor, context.url.searchParams)),
  },
  {
    method: 'GET',
    pattern: '/deals/new',
    access: 'writer',
    handler: (context) => page(newDealPage(context.db, context.actor, context.url.searchParams)),
  },
  {
    method: 'POST',
    pattern: '/deals',
    access: 'writer',
    handler: async (context) => {
      const created = await runForm(
        context,
        'deal.create',
        CREATE_FIELDS,
        await customCreateInput(context, 'deal'),
      );
      const from = relationshipIdOf((await readForm(context)).get('relationshipDealId'));
      return redirect(from ? withSaved(dealPath(from), 'productdeal') : dealPath(created.id));
    },
  },
  {
    method: 'GET',
    pattern: '/deals/:id',
    handler: async (context) => {
      const id = context.params.id ?? '';
      requireVisible(context.db, sightOf(context.db, context.actor), 'deals', id, 'Deal');
      const extras = {
        ...(await filesExtras(context, 'deal', id)),
        ...emailExtras(context, 'deal', id),
      };
      return page(dealPage(context.db, context.actor, id, extras));
    },
  },
  dealAction('deal.update', 'update', UPDATE_FIELDS),
  ownerRoute,
  moveRoute,
  closeConfirmation('win'),
  closeConfirmation('lose'),
  dealAction('deal.setForecast', 'forecast', { forecastCategory: 'text' }),
  winRoute,
  dealAction('deal.lose', 'lose', {
    lostReason: 'text',
    lostCompetitor: 'text',
    lostDetail: 'text',
    closedOn: 'text',
  }),
  dealAction('deal.reopen', 'reopen', { stageId: 'text' }, 'manager'),
];
