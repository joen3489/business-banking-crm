import { definitionFromQuery, objectChangeQuery } from '../reports/builder-definition.ts';
import { resolveObject } from '../reports/builder-custom.ts';
import { resolveUserFilters } from '../reports/builder-users.ts';
import { runBuilder } from '../reports/builder-sql.ts';
import { homeUnitOf, sightOf } from '../auth/sight.ts';
import { AppError } from '../errors.ts';
import { configuredToday } from '../dates.ts';
import { lastMonths, reportFilters } from '../reports/filters.ts';
import { REPORTS } from '../reports/registry.ts';
import { buildSummary } from '../reports/summary.ts';
import { csvRows } from '../reports/table.ts';
import type { ReportContext, ReportDefinition, Section } from '../reports/table.ts';
import { listSavedReports, loadSavedReport } from '../reports/builder-saved.ts';
import { page, readForm, redirect, runForm } from './forms.ts';
import { builderPage, savedListCard, savedReportPage } from './pages/report-builder.ts';
import { summaryPage } from './pages/summary.ts';
import { reportIndexPage, reportPage } from './pages/report-shell.ts';
import { csvResult } from './pages/widgets.ts';
import { roleMayAccess } from './router.ts';
import type { Route, RouteContext } from './router.ts';

/**
 * A banker opening the pipeline or forecast with no owner chosen sees their own deals first; anyone
 * else opening the forecast with no team chosen sees their own team, whose goal Today shows.
 */
function withDefaultOwner(report: ReportDefinition, context: RouteContext): URLSearchParams {
  const params = new URLSearchParams(context.url.searchParams);
  if (report.defaultMine && context.actor.role === 'banker' && !params.has('owner')) {
    params.set('owner', 'mine');
  }
  if (report.defaultTeam && !params.has('team') && !params.get('owner')) {
    params.set('team', homeUnitOf(context.db, context.actor.id));
  }
  return params;
}

function build(report: ReportDefinition, context: RouteContext): [Section[], ReportContext] {
  const today = configuredToday();
  const params = withDefaultOwner(report, context);
  const reportContext: ReportContext = {
    db: context.db,
    actor: context.actor,
    today,
    params,
    filters: reportFilters(
      params,
      today,
      context.actor.id,
      report.defaultMonths ? lastMonths(today, report.defaultMonths) : undefined,
    ),
  };
  return [report.build(reportContext), reportContext];
}

function reportRoutesFor(report: ReportDefinition): Route[] {
  return [
    {
      method: 'GET',
      pattern: `/reports/${report.slug}`,
      access: report.access,
      handler: (context) => {
        const [sections, built] = build(report, context);
        const state = { from: built.filters.from, to: built.filters.to, params: built.params };
        return page(
          reportPage(
            context.db,
            sightOf(context.db, context.actor),
            report,
            sections,
            state,
            built.params.toString(),
          ),
        );
      },
    },
    {
      method: 'GET',
      pattern: `/reports/${report.slug}.csv`,
      access: report.access,
      handler: (context) => {
        const [sections] = build(report, context);
        const wanted = context.url.searchParams.get('section');
        const section = wanted ? sections.find((item) => item.slug === wanted) : sections[0];
        if (!section) {
          throw new AppError(404, 'Report section not found');
        }
        return csvResult(`${section.slug}.csv`, csvRows(section));
      },
    },
  ];
}

function savedSection(context: RouteContext) {
  const report = loadSavedReport(context.db, context.actor, context.params.id ?? '');
  return { report, section: runBuilder(context.db, report.definition, context.actor) };
}

function definitionOf(form: URLSearchParams): unknown {
  try {
    return JSON.parse(form.get('definition') ?? '');
  } catch {
    throw new AppError(400, 'The report definition could not be read.');
  }
}

async function saveAction(context: RouteContext, command: string, extra: Record<string, unknown>) {
  const form = await readForm(context);
  const spec = { name: 'text', shared: 'flag' } as const;
  return runForm(context, command, spec, { ...extra, definition: definitionOf(form) });
}

const builderRoutes: Route[] = [
  {
    method: 'GET',
    pattern: '/reports/builder',
    handler: (context) => {
      const params = objectChangeQuery(context.url.searchParams);
      const typed = definitionFromQuery(params);
      const object = resolveObject(context.db, typed.object);
      const { definition, notices } = object
        ? resolveUserFilters(context.db, typed, object)
        : { definition: typed, notices: [] };
      const savedId = params.get('saved');
      const saved = savedId ? loadSavedReport(context.db, context.actor, savedId) : null;
      const preview = notices.length ? null : runBuilder(context.db, definition, context.actor);
      return page(builderPage(context.db, definition, preview, context.actor, saved, notices));
    },
  },
  {
    method: 'GET',
    pattern: '/reports/saved/:id.csv',
    handler: (context) => {
      const { report, section } = savedSection(context);
      return csvResult(`${report.name}.csv`, csvRows(section));
    },
  },
  {
    method: 'GET',
    pattern: '/reports/saved/:id',
    handler: (context) => {
      const { report, section } = savedSection(context);
      return page(savedReportPage(report, section, context.actor));
    },
  },
  {
    method: 'POST',
    pattern: '/reports/saved',
    handler: async (context) => {
      const saved = await saveAction(context, 'report.save', {});
      return redirect(`/reports/saved/${encodeURIComponent(saved.id)}`);
    },
  },
  {
    method: 'POST',
    pattern: '/reports/saved/:id/update',
    handler: async (context) => {
      const id = context.params.id ?? '';
      await saveAction(context, 'report.update', { id });
      return redirect(`/reports/saved/${encodeURIComponent(id)}`);
    },
  },
  {
    method: 'POST',
    pattern: '/reports/saved/:id/archive',
    handler: async (context) => {
      await runForm(context, 'report.archive', {}, { id: context.params.id ?? '' });
      return redirect('/reports');
    },
  },
];

/** B9: this module's routes, spread into the route table in routes.ts. */
export const reportRoutes: Route[] = [
  {
    method: 'GET',
    pattern: '/reports',
    handler: ({ db, actor }) =>
      page(
        reportIndexPage(
          REPORTS.filter((report) => roleMayAccess(report.access, actor.role)),
          savedListCard(listSavedReports(db, actor), actor),
        ),
      ),
  },
  {
    method: 'GET',
    pattern: '/reports/summary',
    access: 'manager',
    handler: ({ db, actor, url }) => {
      const params = url.searchParams;
      const choice = { period: params.get('period'), team: params.get('team') };
      const summary = buildSummary(db, actor, configuredToday(), choice);
      return page(summaryPage(summary, params.get('view') === 'print'));
    },
  },
  ...builderRoutes,
  ...REPORTS.flatMap(reportRoutesFor),
];
