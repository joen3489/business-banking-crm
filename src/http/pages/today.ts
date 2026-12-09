import type { Actor } from '../../auth/actor.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { card, pageHeader } from './layout-widgets.ts';

/** The banker's home page. Sections are added by the modules that own their data. */
export function todayPage(actor: Actor): SafeHtml {
  return layout(
    'Today',
    html`${pageHeader('Today', `Welcome, ${actor.name}`)}
    ${card('Getting started', html`<p>Your pipeline, tasks and key dates will appear here.</p>`)}`,
  );
}
