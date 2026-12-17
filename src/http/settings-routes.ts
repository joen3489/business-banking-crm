import { page } from './forms.ts';
import { glossaryPage, settingsIndexPage } from './pages/settings-index.ts';
import type { Route } from './router.ts';

/** The Settings index (the sidebar's Settings heading) and the Glossary under Help. */
export const settingsRoutes: Route[] = [
  {
    method: 'GET',
    pattern: '/settings',
    access: 'manager',
    handler: (context) => page(settingsIndexPage(context.actor)),
  },
  { method: 'GET', pattern: '/glossary', handler: () => page(glossaryPage()) },
];
