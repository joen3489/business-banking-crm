import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { card, pageHeader } from './layout-widgets.ts';
import { postForm } from './widgets.ts';

/** Form fields the page draws itself; everything else the person posted is carried to the confirmation. */
const OWN_FIELDS = new Set(['_csrf', '_form', '_page', 'idempotencyKey', 'expectedVersion']);

export const LEAVES_SIGHT_TEXT =
  'You will no longer see this deal after the change. Only an admin or a manager above that team can move it back.';

/** The second page of a hand-off out of sight: the same form again, plus `confirmLeavesSight`. */
export function confirmHandOffPage(
  action: string,
  posted: URLSearchParams,
  cancelHref: string,
): SafeHtml {
  const carried = [...posted.entries()]
    .filter(([name]) => !OWN_FIELDS.has(name) && name !== 'confirmLeavesSight')
    .map(([name, value]) => html`<input type="hidden" name="${name}" value="${value}" />`);
  const confirmed = html`<input type="hidden" name="confirmLeavesSight" value="1" />`;
  const version = Number(posted.get('expectedVersion'));
  const form = postForm(
    action,
    'Confirm',
    [...carried, confirmed],
    Number.isInteger(version) && version > 0 ? version : undefined,
  );
  return layout(
    'Confirm the hand-off',
    html`${pageHeader('Confirm the hand-off')}
    ${card(
      'Before you continue',
      html`<p class="note" role="alert">${LEAVES_SIGHT_TEXT}</p>
        ${form}
        <p><a class="button" href="${cancelHref}">Cancel</a></p>`,
    )}`,
  );
}
