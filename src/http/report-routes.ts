import { AppError } from '../errors.ts';
import { configuredToday } from '../dates.ts';
import { reportFilters } from '../reports/filters.ts';
import { REPORTS } from '../reports/registry.ts';
import { csvRows } from '../reports/table.ts';
import type { ReportContext, ReportDefinition, Section } from '../reports/table.ts';
import { page } from './forms.ts';
import { reportIndexPage, reportPage } from './pages/report-shell.ts';
import { csvResult } from './pages/widgets.ts';
import type { Route, RouteContext } from './router.ts';

function build(report: ReportDefinition, context: RouteContext): [Section[], ReportContext] {
  const today = configuredToday();
  const reportContext: ReportContext = {
    db: context.db,
    actor: context.actor,
    today,
    params: context.url.searchParams,
    filters: reportFilters(context.url.searchParams, today, context.actor.id),
  };
  return [report.build(reportContext), reportContext];
}

function reportRoutesFor(report: ReportDefinition): Route[] {
  return [
    {
      method: 'GET',
      pattern: `/reports/${report.slug}`,
      handler: (context) => {
        const [sections, built] = build(report, context);
        const state = { from: built.filters.from, to: built.filters.to, params: built.params };
        return page(reportPage(context.db, report, sections, state, context.url.search.slice(1)));
      },
    },
    {
      method: 'GET',
      pattern: `/reports/${report.slug}.csv`,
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

/** B9: this module's routes, spread into the route table in routes.ts. */
export const reportRoutes: Route[] = [
  { method: 'GET', pattern: '/reports', handler: () => page(reportIndexPage(REPORTS)) },
  ...REPORTS.flatMap(reportRoutesFor),
];
