import { page, redirect, runForm } from './forms.ts';
import { templateBase, templatesPage } from './pages/email-templates.ts';
import type { TemplateScope } from './pages/email-templates.ts';
import type { Access, Route, RouteContext } from './router.ts';

const TEXT = { name: 'text', subject: 'text', body: 'text' } as const;

function templateRoutes(scope: TemplateScope, access: Access): Route[] {
  const base = templateBase(scope);
  const action = (verb: string, command: string, spec: Record<string, 'text'>): Route => ({
    method: 'POST',
    pattern: `${base}/:id/${verb}`,
    access,
    handler: async (context: RouteContext) => {
      await runForm(context, command, spec, { id: context.params.id });
      return redirect(base);
    },
  });
  return [
    {
      method: 'GET',
      pattern: base,
      access: scope === 'shared' ? 'manager' : 'staff',
      handler: (context) =>
        page(templatesPage(context.db, context.actor, scope, context.actor.role !== 'analyst')),
    },
    {
      method: 'POST',
      pattern: base,
      access,
      handler: async (context) => {
        await runForm(context, 'emailTemplate.create', TEXT, { scope });
        return redirect(base);
      },
    },
    action('update', 'emailTemplate.update', TEXT),
    action('archive', 'emailTemplate.archive', {}),
    action('restore', 'emailTemplate.restore', {}),
  ];
}

export const emailTemplateRoutes: Route[] = [
  ...templateRoutes('shared', 'manager'),
  ...templateRoutes('personal', 'writer'),
];
