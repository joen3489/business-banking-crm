import { html, registerSavedNotice } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { AFTER_PATH } from './after-meeting.ts';
import { weekdayTag } from './when.ts';
import { postForm } from './widgets.ts';

/** "Saved. Follow-up due Tue Dec 15. Undo", drawn on the page a save returns to. */
function savedNotice(query: URLSearchParams): SafeHtml {
  const receipt = query.get('receipt') ?? '';
  const due = query.get('due');
  const back = query.get('back') ?? '/';
  const followUp = due ? html` Follow-up due ${weekdayTag(due)}.` : '';
  const undo = receipt
    ? postForm(
        `${AFTER_PATH}/${encodeURIComponent(receipt)}/undo`,
        'Undo',
        [html`<input type="hidden" name="returnTo" value="${back}" />`],
        undefined,
        { small: true },
      )
    : '';
  return html`<div class="notice board-notice" role="status">
    <span>Saved.${followUp}</span> ${undo}
  </div>`;
}

registerSavedNotice('after', savedNotice);
registerSavedNotice('undone', () => html`<p class="notice" role="status">Undone.</p>`);
registerSavedNotice(
  'person',
  () => html`<p class="notice" role="status">Person added to this deal.</p>`,
);
