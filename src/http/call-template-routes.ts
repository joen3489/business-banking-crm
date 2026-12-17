import { page, redirect, runForm } from './forms.ts';
import type { FieldSpec } from './forms.ts';
import { CALL_TEMPLATES_PATH, callTemplatesPage } from './pages/call-templates.ts';
import type { Route, RouteContext } from './router.ts';

const FIELDS: FieldSpec = { name: 'text', body: 'text', callType: 'text' };
const SAVED = `${CALL_TEMPLATES_PATH}?saved=call-template`;

function action(verb: string, command: string, spec: FieldSpec): Route {
  return {
    method: 'POST',
    pattern: `${CALL_TEMPLATES_PATH}/:id/${verb}`,
    access: 'manager',
    handler: async (context: RouteContext) => {
      await runForm(context, command, spec, { id: context.params.id });
      return redirect(SAVED);
    },
  };
}

/** Settings, Call report templates: admins and managers, like shared email templates. */
export const callTemplateRoutes: Route[] = [
  {
    method: 'GET',
    pattern: CALL_TEMPLATES_PATH,
    access: 'manager',
    handler: (context) => page(callTemplatesPage(context.db)),
  },
  {
    method: 'POST',
    pattern: CALL_TEMPLATES_PATH,
    access: 'manager',
    handler: async (context) => {
      await runForm(context, 'callTemplate.create', FIELDS);
      return redirect(SAVED);
    },
  },
  action('update', 'callTemplate.update', FIELDS),
  action('archive', 'callTemplate.archive', {}),
  action('restore', 'callTemplate.restore', {}),
];
