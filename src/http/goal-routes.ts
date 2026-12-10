import { configuredToday } from '../dates.ts';
import { isMoneyMetric } from '../domain/forecast.ts';
import type { PeriodKind } from '../domain/forecast.ts';
import { AppError } from '../errors.ts';
import { gridStart } from '../goals/grid.ts';
import { page, readForm, redirect, runForm } from './forms.ts';
import { goalsCsvRows, goalsPage } from './pages/goals.ts';
import type { GoalsView } from './pages/goals.ts';
import { csvResult } from './pages/widgets.ts';
import type { Route, RouteContext } from './router.ts';

function viewOf(context: RouteContext): GoalsView {
  const params = context.url.searchParams;
  const kind: PeriodKind = params.get('period') === 'quarter' ? 'quarter' : 'month';
  return { kind, start: gridStart(kind, params.get('start') ?? '', configuredToday()) };
}

function targetOf(form: URLSearchParams, metric: string): number {
  const money = isMoneyMetric(metric);
  const text = (form.get(money ? 'targetDollars' : 'targetCount') ?? '').trim();
  const value = money ? Math.round(Number(text.replace(/[$,]/g, '')) * 100) : Number(text);
  if (text === '' || !Number.isInteger(value) || value < 0) {
    throw new AppError(400, 'Enter the target as a whole number, or dollars for an amount');
  }
  return value;
}

export const goalRoutes: Route[] = [
  {
    method: 'GET',
    pattern: '/goals',
    handler: (context) => page(goalsPage(context.db, context.actor, viewOf(context))),
  },
  {
    method: 'GET',
    pattern: '/goals.csv',
    handler: (context) =>
      csvResult('goals.csv', goalsCsvRows(context.db, context.actor, viewOf(context))),
  },
  {
    method: 'POST',
    pattern: '/goals',
    access: 'manager',
    handler: async (context) => {
      const form = await readForm(context);
      const [ownerType, ...rest] = (form.get('owner') ?? '').split(':');
      const metric = form.get('metric') ?? '';
      const period = form.get('period') ?? 'month';
      await runForm(
        context,
        'goal.set',
        { metric: 'text', period: 'text', periodStart: 'text', product: 'text' },
        { ownerType, ownerId: rest.join(':'), target: targetOf(form, metric) },
      );
      const start = form.get('periodStart') ?? '';
      return redirect(`/goals?${new URLSearchParams({ period, start })}`);
    },
  },
  {
    method: 'POST',
    pattern: '/goals/remove',
    access: 'manager',
    handler: async (context) => {
      await runForm(context, 'goal.remove', { id: 'text' });
      return redirect('/goals');
    },
  },
];
