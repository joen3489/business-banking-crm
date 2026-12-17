import { sameSitePath } from '../auth/entra.ts';
import { page, readForm, redirect, runForm } from './forms.ts';
import { companyPath } from './paths.ts';
import { FOLLOW_UP_ROWS, REVIEW_PATH, reviewPage } from './pages/review-page.ts';
import './pages/review-notice.ts';
import type { Route, RouteContext } from './router.ts';

/** The follow-up rows that have a title; a row with only a date is left out. */
function tasksOf(form: URLSearchParams): { title: string; dueOn: string | null }[] {
  return Array.from({ length: FOLLOW_UP_ROWS }, (_unused, index) => index + 1).flatMap((number) => {
    const title = (form.get(`taskTitle${number}`) ?? '').trim();
    return title ? [{ title, dueOn: form.get(`taskDue${number}`) || null }] : [];
  });
}

type Saved = { id: string; companyId: string; nextReviewOn: string };

async function saveReview(context: RouteContext) {
  const form = await readForm(context);
  const companyId = context.params.id ?? '';
  const saved = (await runForm(
    context,
    'company.reviewSave',
    { notes: 'text', nextReviewOn: 'text' },
    { companyId, tasks: tasksOf(form) },
  )) as unknown as Saved;
  const marks = new URLSearchParams({
    saved: 'review',
    receipt: saved.id,
    next: saved.nextReviewOn,
  });
  return redirect(`${companyPath(saved.companyId)}?${marks.toString()}`);
}

async function undoReview(context: RouteContext) {
  const form = await readForm(context);
  await runForm(context, 'company.reviewUndo', {}, { id: context.params.id ?? '' });
  const back = new URL(sameSitePath(form.get('returnTo')), 'http://local');
  back.searchParams.set('saved', 'reviewUndone');
  return redirect(`${back.pathname}${back.search}`);
}

/** The annual relationship review: its page, its one Save and its Undo. */
export const reviewRoutes: Route[] = [
  {
    method: 'GET',
    pattern: `/companies/:id${REVIEW_PATH}`,
    access: 'writer',
    handler: (context) => page(reviewPage(context.db, context.actor, context.params.id ?? '')),
  },
  {
    method: 'POST',
    pattern: `/companies/:id${REVIEW_PATH}`,
    access: 'writer',
    handler: saveReview,
  },
  {
    method: 'POST',
    pattern: '/companies/:id/next-review',
    access: 'writer',
    handler: async (context) => {
      const id = context.params.id ?? '';
      await runForm(context, 'company.setNextReview', { nextReviewOn: 'text' }, { id });
      return redirect(`${companyPath(id)}?saved=reviewDate#review`);
    },
  },
  { method: 'POST', pattern: '/reviews/:id/undo', access: 'writer', handler: undoReview },
];
