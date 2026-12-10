import { requireVisible } from '../auth/scope.ts';
import { sightOf } from '../auth/sight.ts';
import { listParams } from './list-defaults.ts';
import { page, readForm, redirect, runForm } from './forms.ts';
import type { FieldSpec } from './forms.ts';
import { customCreateInput } from './custom-form.ts';
import { emailExtras } from './email-routes.ts';
import { filesExtras } from './files-routes.ts';
import { csvResult } from './pages/widgets.ts';
import { dealClosePage } from './pages/deal-close.ts';
import type { CloseOutcome } from './pages/deal-close.ts';
import { dealPage } from './pages/deal-record.ts';
import { newDealPage } from './pages/deal-forms.ts';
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
    handler: (context) =>
      page(newDealPage(context.db, context.actor, context.url.searchParams.get('companyId') ?? '')),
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
      return redirect(dealPath(created.id));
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
  dealAction('deal.setOwner', 'owner', { ownerId: 'text' }),
  dealAction('deal.move', 'move', { stageId: 'text' }),
  closeConfirmation('win'),
  closeConfirmation('lose'),
  dealAction('deal.setForecast', 'forecast', { forecastCategory: 'text' }),
  dealAction('deal.win', 'win', { closedAmountCents: 'dollars', closedOn: 'text' }),
  dealAction('deal.lose', 'lose', { lostReason: 'text', lostDetail: 'text', closedOn: 'text' }),
  dealAction('deal.reopen', 'reopen', { stageId: 'text' }, 'manager'),
];
