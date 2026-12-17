import { sameSitePath } from '../auth/entra.ts';
import { teamDefaultRedirect } from './list-defaults.ts';
import { configuredToday } from '../dates.ts';
import { page, readForm, redirect, runForm } from './forms.ts';
import type { FieldSpec } from './forms.ts';
import { newTaskPage } from './pages/task-forms.ts';
import { taskPage } from './pages/task-record.ts';
import { tasksCsvRows, tasksPage } from './pages/tasks.ts';
import { csvResult } from './pages/widgets.ts';
import { taskPath } from './paths.ts';
import { pageReturnTo, withSaved } from './return-to.ts';
import type { Route, RouteContext, RouteResult } from './router.ts';

const CREATE_FIELDS: FieldSpec = {
  title: 'text',
  type: 'text',
  priority: 'text',
  ownerId: 'text',
  dueOn: 'text',
  notes: 'text',
  companyId: 'text',
  contactId: 'text',
  dealId: 'text',
  loanId: 'text',
  referralSourceId: 'text',
  originEventId: 'text',
  originKeyDate: 'text',
};

const UPDATE_FIELDS: FieldSpec = {
  title: 'text',
  type: 'text',
  priority: 'text',
  dueOn: 'text',
  notes: 'text',
};

/** A same-site path from a form field, or the fallback; never an outside address. */
function localPath(value: string | null, fallback: string): string {
  return sameSitePath(value, fallback);
}

async function createTask(context: RouteContext): Promise<RouteResult> {
  const created = await runForm(context, 'task.create', CREATE_FIELDS);
  const form = await readForm(context);
  const fromPage = pageReturnTo(form);
  const back = form.get('returnTo') ?? (fromPage ? withSaved(fromPage, 'task') : null);
  return redirect(localPath(back, taskPath(created.id)));
}

/** Today's address carries the finished task for one view, so its notice can offer Undo. */
function withDoneNotice(path: string, taskId: string): string {
  const url = new URL(path, 'http://local');
  if (url.pathname === '/') {
    url.searchParams.set('done', taskId);
  }
  return `${url.pathname}${url.search}`;
}

function withoutDoneNotice(path: string): string {
  const url = new URL(path, 'http://local');
  url.searchParams.delete('done');
  return `${url.pathname}${url.search}`;
}

/** Where a POST about a task lands: Done honours the page's `returnTo`; Snooze says so. */
function landing(verb: string, back: string, id: string, form: URLSearchParams): string {
  if (verb === 'complete') {
    const asked = pageReturnTo(form);
    const target = withDoneNotice(asked ?? back, id);
    return asked && new URL(target, 'http://local').pathname !== '/'
      ? withSaved(target, 'taskdone')
      : target;
  }
  const plain = withoutDoneNotice(back);
  return verb === 'snooze' ? withSaved(plain, 'snoozed') : plain;
}

/** A POST about one task. Done returns to the page it was clicked on; the rest to the task. */
function taskAction(verb: string, spec: FieldSpec, returnToPage = false): Route {
  return {
    method: 'POST',
    pattern: `/tasks/:id/${verb}`,
    handler: async (context) => {
      const id = context.params.id ?? '';
      await runForm(context, `task.${verb}`, spec, { id });
      const form = await readForm(context);
      const back = localPath(returnToPage ? form.get('_page') : null, taskPath(id));
      return redirect(landing(verb, back, id, form));
    },
  };
}

export const taskRoutes: Route[] = [
  {
    method: 'GET',
    pattern: '/tasks',
    handler: (context) =>
      teamDefaultRedirect(context, 'tasks') ??
      page(tasksPage(context.db, context.actor, context.url.searchParams, configuredToday())),
  },
  {
    method: 'GET',
    pattern: '/tasks.csv',
    handler: (context) =>
      csvResult(
        'tasks.csv',
        tasksCsvRows(context.db, context.actor, context.url.searchParams, configuredToday()),
      ),
  },
  {
    method: 'GET',
    pattern: '/tasks/new',
    handler: (context) => page(newTaskPage(context.db, context.actor, context.url.searchParams)),
  },
  { method: 'POST', pattern: '/tasks', handler: createTask },
  {
    method: 'GET',
    pattern: '/tasks/:id',
    handler: (context) => page(taskPage(context.db, context.actor, context.params.id ?? '')),
  },
  taskAction('update', UPDATE_FIELDS),
  taskAction('complete', { logActivity: 'flag' }, true),
  taskAction('snooze', { until: 'text' }, true),
  taskAction('cancel', {}),
  taskAction('reopen', {}, true),
  taskAction('reassign', { ownerId: 'text' }),
];
