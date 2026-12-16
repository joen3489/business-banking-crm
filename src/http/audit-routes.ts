import { mayReadAudit } from '../domain/access-settings.ts';
import { AppError } from '../errors.ts';
import { page, redirect, runForm } from './forms.ts';
import { accessReviewCsv, accessReviewPage } from './pages/access-review.ts';
import { accessSettingsPage } from './pages/access-settings.ts';
import { auditCsv, auditPage } from './pages/audit.ts';
import { csvResult } from './pages/widgets.ts';
import type { Route, RouteContext } from './router.ts';

function requireAuditReader(context: RouteContext): void {
  if (!mayReadAudit(context.db, context.actor.role)) {
    throw new AppError(403, 'The audit report is not open to your role');
  }
}

export const auditRoutes: Route[] = [
  {
    method: 'GET',
    pattern: '/admin/audit',
    handler: (context) => {
      requireAuditReader(context);
      return page(auditPage(context.db, context.actor, context.url));
    },
  },
  {
    method: 'GET',
    pattern: '/admin/audit.csv',
    handler: (context) => {
      requireAuditReader(context);
      return csvResult('audit.csv', auditCsv(context.db, context.actor, context.url));
    },
  },
  {
    method: 'GET',
    pattern: '/admin/access',
    access: 'admin',
    handler: (context) => page(accessSettingsPage(context.db, new Date().toISOString())),
  },
  {
    method: 'POST',
    pattern: '/admin/access',
    access: 'admin',
    handler: async (context) => {
      await runForm(
        context,
        'accessSettings.update',
        {
          analystsReadAudit: 'flag',
          csvManager: 'flag',
          csvBanker: 'flag',
          csvAnalyst: 'flag',
          recordViewKeepDays: 'int',
        },
        { id: 'main' },
      );
      return redirect('/admin/access?saved=log');
    },
  },
  {
    method: 'POST',
    pattern: '/admin/retention',
    access: 'admin',
    handler: async (context) => {
      const months = 'int';
      await runForm(
        context,
        'retention.update',
        {
          auditLogMonths: months,
          activitiesMonths: months,
          loggedMailMonths: months,
          recordViewsUntilIt: 'flag',
        },
        { id: 'main' },
      );
      return redirect('/admin/access?saved=log');
    },
  },
  {
    method: 'GET',
    pattern: '/admin/access-review',
    access: 'admin',
    handler: (context) => page(accessReviewPage(context.db, new Date().toISOString())),
  },
  {
    method: 'GET',
    pattern: '/admin/access-review.csv',
    access: 'admin',
    handler: (context) =>
      csvResult('access-review.csv', accessReviewCsv(context.db, new Date().toISOString())),
  },
  {
    method: 'POST',
    pattern: '/admin/access-review',
    access: 'admin',
    handler: async (context) => {
      await runForm(context, 'accessReview.mark', { note: 'text' });
      return redirect('/admin/access-review?saved=log');
    },
  },
];
