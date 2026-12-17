import { readForm, redirect, runForm } from './forms.ts';
import { PROMISE_PATH } from './pages/deal-promise-panel.ts';
import { RECEIVER_PATH, REFER_PATH } from './pages/referrals-out.ts';
import { companyPath, dealPath } from './paths.ts';
import type { Route, RouteContext } from './router.ts';

async function referOut(context: RouteContext) {
  const companyId = context.params.id ?? '';
  await runForm(
    context,
    'referralOut.create',
    { product: 'text', contactId: 'text', referredTo: 'text', notes: 'text' },
    { companyId },
  );
  return redirect(`${companyPath(companyId)}?saved=referred#sec-referrals-out`);
}

async function setReceiver(context: RouteContext) {
  const id = context.params.id ?? '';
  await runForm(context, 'referralOut.setReceiver', { referredTo: 'text' }, { id });
  return redirect(`${dealPath(id)}?saved=receiver`);
}

async function setPromise(context: RouteContext) {
  const id = context.params.id ?? '';
  const form = await readForm(context);
  await runForm(
    context,
    'deal.setPromise',
    { expectedDepositsCents: 'dollars' },
    { id, expectedTreasury: form.getAll('expectedTreasury') },
  );
  return redirect(`${dealPath(id)}?saved=promise#sec-promise`);
}

/**
 * Referrals out to other departments (sent from a company page, kept on their own deal) and the
 * relationship promised on a lending deal.
 */
export const referralOutRoutes: Route[] = [
  { method: 'POST', pattern: `/companies/:id${REFER_PATH}`, access: 'writer', handler: referOut },
  { method: 'POST', pattern: `/deals/:id${RECEIVER_PATH}`, access: 'writer', handler: setReceiver },
  { method: 'POST', pattern: `/deals/:id${PROMISE_PATH}`, access: 'writer', handler: setPromise },
];
