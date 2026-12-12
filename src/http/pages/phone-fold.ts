import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { card } from './layout-widgets.ts';

/**
 * A card that is folded away on the phone and open on larger screens. The summary line is the
 * phone's heading; the style sheet shows the card's own heading and body on wide screens.
 */
export function foldCard(title: string, body: SafeHtml): SafeHtml {
  return html`<details class="phone-fold">
    <summary>${title}</summary>
    ${card(title, body)}
  </details>`;
}
