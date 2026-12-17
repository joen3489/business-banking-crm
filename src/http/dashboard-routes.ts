import { page, readForm, redirect, runForm } from './forms.ts';
import type { FieldSpec } from './forms.ts';
import {
  DASHBOARDS_PATH,
  dashboardPage,
  dashboardPath,
  dashboardsPage,
} from './pages/dashboards.ts';
import type { Route, RouteContext } from './router.ts';

function done(id: string, what: string): string {
  return `${dashboardPath(id)}?saved=dashboard&done=${what}`;
}

async function create(context: RouteContext) {
  const form = await readForm(context);
  const created = await runForm(
    context,
    'dashboard.create',
    { name: 'text' },
    {
      sharedUnitId: form.get('sharedUnitId') || null,
    },
  );
  return redirect(done(created.id, 'created'));
}

type Change = {
  command: string;
  spec: FieldSpec;
  /** The command's input beyond the form spec, from the form and the route ids. */
  input: (form: URLSearchParams, context: RouteContext) => Record<string, unknown>;
  done: (form: URLSearchParams) => string;
};

function change(spec: Change) {
  return async (context: RouteContext) => {
    const form = await readForm(context);
    await runForm(context, spec.command, spec.spec, spec.input(form, context));
    const id = context.params.id ?? '';
    const what = spec.done(form);
    return redirect(
      what === 'archived' ? `${DASHBOARDS_PATH}?saved=dashboard&done=archived` : done(id, what),
    );
  };
}

const own = (context: RouteContext) => ({ id: context.params.id ?? '' });
const tile = (context: RouteContext) => ({ id: context.params.tileId ?? '' });

const post = (pattern: string, spec: Change): Route => ({
  method: 'POST',
  pattern,
  handler: change(spec),
});

/** Dashboards: the list, one dashboard, and the forms that change them. */
export const dashboardRoutes: Route[] = [
  { method: 'GET', pattern: DASHBOARDS_PATH, handler: (c) => page(dashboardsPage(c.db, c.actor)) },
  { method: 'POST', pattern: DASHBOARDS_PATH, handler: create },
  {
    method: 'GET',
    pattern: `${DASHBOARDS_PATH}/:id`,
    handler: (c) => page(dashboardPage(c.db, c.actor, c.params.id ?? '')),
  },
  post(`${DASHBOARDS_PATH}/:id/rename`, {
    command: 'dashboard.rename',
    spec: { name: 'text' },
    input: (_form, context) => own(context),
    done: () => 'renamed',
  }),
  post(`${DASHBOARDS_PATH}/:id/share`, {
    command: 'dashboard.share',
    spec: {},
    input: (form, context) => ({ ...own(context), sharedUnitId: form.get('sharedUnitId') || null }),
    done: (form) => (form.get('sharedUnitId') ? 'shared' : 'unshared'),
  }),
  post(`${DASHBOARDS_PATH}/:id/archive`, {
    command: 'dashboard.archive',
    spec: {},
    input: (_form, context) => own(context),
    done: () => 'archived',
  }),
  post(`${DASHBOARDS_PATH}/:id/tiles`, {
    command: 'dashboard.addTile',
    spec: { savedReportId: 'text', display: 'text' },
    input: (_form, context) => ({ dashboardId: context.params.id ?? '' }),
    done: () => 'added',
  }),
  post(`${DASHBOARDS_PATH}/:id/tiles/:tileId/move`, {
    command: 'dashboard.moveTile',
    spec: { direction: 'text' },
    input: (_form, context) => tile(context),
    done: () => 'moved',
  }),
  post(`${DASHBOARDS_PATH}/:id/tiles/:tileId/remove`, {
    command: 'dashboard.removeTile',
    spec: {},
    input: (_form, context) => tile(context),
    done: () => 'removed',
  }),
];
