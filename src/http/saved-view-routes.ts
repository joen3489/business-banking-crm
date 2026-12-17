import { runCommand } from '../commands/index.ts';
import { cleanViewQuery, isViewList, joinColumns, usableViewQuery } from '../domain/saved-views.ts';
import type { ViewList } from '../domain/saved-views.ts';
import { AppError } from '../errors.ts';
import { readForm, redirect } from './forms.ts';
import type { Route, RouteContext } from './router.ts';

type ViewRow = { list_name: string; name: string; query: string; columns: string | null };

function backTo(list: string, query: string, done: string, name: string): string {
  const params = new URLSearchParams(query);
  params.set('viewDone', done);
  params.set('viewName', name);
  return `/${list}?${params.toString()}`;
}

function send(context: RouteContext, form: URLSearchParams, command: string, input: object) {
  return runCommand(context.db, context.actor, {
    command,
    idempotencyKey: form.get('idempotencyKey') ?? '',
    input,
    expectedVersion: form.has('expectedVersion') ? Number(form.get('expectedVersion')) : undefined,
  });
}

async function create(context: RouteContext) {
  const form = await readForm(context);
  const list = form.get('list') ?? '';
  if (!isViewList(list)) {
    throw new AppError(400, 'Choose a list to save the view for.');
  }
  const name = (form.get('name') ?? '').trim();
  send(context, form, 'savedView.create', {
    list,
    name,
    query: form.get('query') ?? '',
    sharedUnitId: form.get('sharedUnitId') || null,
  });
  return redirect(backTo(list, cleanViewQuery(list, form.get('query') ?? ''), 'saved', name));
}

/** The view a form is about: the command itself refuses another person's, so this only finds the list. */
function viewOf(context: RouteContext): ViewRow {
  const row = context.db
    .prepare('SELECT list_name, name, query, columns FROM saved_views WHERE id = ?')
    .get(context.params.id ?? '') as ViewRow | undefined;
  if (!row) {
    throw new AppError(404, 'Saved view not found');
  }
  return row;
}

type Change = {
  command: string;
  input: (form: URLSearchParams, id: string) => { name?: string } & Record<string, unknown>;
  done: (form: URLSearchParams) => string;
  /** Whether the page lands on the view's own filters (false after it is deleted). */
  keepQuery: boolean;
};

function change(spec: Change) {
  return async (context: RouteContext) => {
    const form = await readForm(context);
    const before = viewOf(context);
    const input = spec.input(form, context.params.id ?? '');
    send(context, form, spec.command, input);
    const after = viewOf(context);
    const list = before.list_name as ViewList;
    const query = spec.keepQuery
      ? joinColumns(usableViewQuery(list, after.query), after.columns)
      : '';
    return redirect(backTo(before.list_name, query, spec.done(form), input.name ?? before.name));
  };
}

export const savedViewRoutes: Route[] = [
  { method: 'POST', pattern: '/views', handler: create },
  {
    method: 'POST',
    pattern: '/views/:id/rename',
    handler: change({
      command: 'savedView.rename',
      input: (form, id) => ({ id, name: (form.get('name') ?? '').trim() }),
      done: () => 'renamed',
      keepQuery: true,
    }),
  },
  {
    method: 'POST',
    pattern: '/views/:id/share',
    handler: change({
      command: 'savedView.share',
      input: (form, id) => ({ id, sharedUnitId: form.get('sharedUnitId') || null }),
      done: (form) => (form.get('sharedUnitId') ? 'shared' : 'unshared'),
      keepQuery: true,
    }),
  },
  {
    method: 'POST',
    pattern: '/views/:id/delete',
    handler: change({
      command: 'savedView.delete',
      input: (_form, id) => ({ id }),
      done: () => 'deleted',
      keepQuery: false,
    }),
  },
  {
    method: 'POST',
    pattern: '/views/:id/columns',
    handler: change({
      command: 'savedView.setColumns',
      input: (form, id) => ({ id, columns: form.getAll('cols').join(',') }),
      done: () => 'columns',
      keepQuery: true,
    }),
  },
  {
    method: 'POST',
    pattern: '/views/:id/team-default',
    access: 'manager',
    handler: change({
      command: 'savedView.setTeamDefault',
      input: (form, id) => ({ id, teamDefault: form.get('teamDefault') === '1' }),
      done: (form) => (form.get('teamDefault') === '1' ? 'teamDefault' : 'teamDefaultOff'),
      keepQuery: true,
    }),
  },
];
