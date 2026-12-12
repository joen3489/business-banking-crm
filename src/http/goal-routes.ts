import { configuredToday } from '../dates.ts';
import { isMoneyMetric, periodEndOf, periodStartOf } from '../domain/forecast.ts';
import type { PeriodKind } from '../domain/forecast.ts';
import { AppError } from '../errors.ts';
import { seenVersion } from '../goals/form-versions.ts';
import { gridStart } from '../goals/grid.ts';
import { page, readForm, redirect, runForm } from './forms.ts';
import { goalsGridPage } from './pages/goals-grid.ts';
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

type GridCell = {
  ownerType: string;
  ownerId: string;
  metric: string;
  target: number;
  expectedVersion?: number;
};

/** A typed target as cents (amounts) or a count; 400 when it is not a number. */
function typedTarget(typed: string, metric: string): number {
  const value = Number(typed.replace(/[$,]/g, '')) * (isMoneyMetric(metric) ? 100 : 1);
  const counted = !isMoneyMetric(metric);
  if (!Number.isFinite(value) || value < 0 || (counted && !Number.isInteger(value))) {
    throw new AppError(
      400,
      `"${typed}" is not a number. Type a whole number, or dollars for an amount.`,
    );
  }
  return Math.round(value);
}

/** The filled cells of the goals grid; a blank cell is left as it is. */
function gridCells(form: URLSearchParams, period: PeriodKind, periodStart: string): GridCell[] {
  const versions = form.get('versions') ?? '';
  const cells: GridCell[] = [];
  for (const [name, value] of form) {
    const [prefix, owner = '', metric = ''] = name.split('|');
    if (prefix !== 'cell' || value.trim() === '') {
      continue;
    }
    const [ownerType = '', ...rest] = owner.split(':');
    const ownerId = rest.join(':');
    const key = { ownerType, ownerId, period, periodStart, metric, product: '' };
    const target = typedTarget(value.trim(), metric);
    cells.push({ ownerType, ownerId, metric, target, expectedVersion: seenVersion(versions, key) });
  }
  return cells;
}

function gridPeriod(form: URLSearchParams): { period: PeriodKind; periodStart: string } {
  return {
    period: form.get('period') === 'quarter' ? 'quarter' : 'month',
    periodStart: form.get('periodStart') ?? '',
  };
}

function gridNotice(base: Record<string, string>, changed: unknown, copied: boolean): string {
  const marks = {
    ...base,
    saved: 'goalgrid',
    changed: String((changed as { changed: number }).changed),
  };
  return `/goals/grid?${new URLSearchParams(copied ? { ...marks, copied: '1' } : marks)}`;
}

const gridRoutes: Route[] = [
  {
    method: 'GET',
    pattern: '/goals/grid',
    access: 'manager',
    handler: (context) => page(goalsGridPage(context.db, context.actor, viewOf(context))),
  },
  {
    method: 'POST',
    pattern: '/goals/grid',
    access: 'manager',
    handler: async (context) => {
      const form = await readForm(context);
      const { period, periodStart } = gridPeriod(form);
      const cells = gridCells(form, period, periodStart);
      if (cells.length === 0) {
        throw new AppError(400, 'Type at least one target to save');
      }
      const saved = await runForm(context, 'goal.saveGrid', {}, { period, periodStart, cells });
      return redirect(gridNotice({ period, start: periodStart }, saved, false));
    },
  },
  {
    method: 'POST',
    pattern: '/goals/grid/copy',
    access: 'manager',
    handler: async (context) => {
      const { period, periodStart } = gridPeriod(await readForm(context));
      const saved = await runForm(context, 'goal.copyForward', {}, { period, periodStart });
      const next = periodEndOf(period, periodStartOf(period, periodStart));
      return redirect(gridNotice({ period, start: next }, saved, true));
    },
  },
];

export const goalRoutes: Route[] = [
  ...gridRoutes,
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
      const expected = seenVersion(form.get('versions') ?? '', {
        ownerType: ownerType ?? '',
        ownerId: rest.join(':'),
        period: period === 'quarter' ? 'quarter' : 'month',
        periodStart: form.get('periodStart') ?? '',
        metric,
        product: form.get('product') ?? '',
      });
      await runForm(
        context,
        'goal.set',
        { metric: 'text', period: 'text', periodStart: 'text', product: 'text' },
        { ownerType, ownerId: rest.join(':'), target: targetOf(form, metric) },
        expected,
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
      // The form's choice is `id:version`; the version is the one the manager saw.
      const form = await readForm(context);
      const [id, version] = (form.get('id') ?? '').split(':');
      await runForm(context, 'goal.remove', {}, { id }, version ? Number(version) : undefined);
      return redirect('/goals');
    },
  },
];
