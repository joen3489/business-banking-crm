import { html, registerSavedNotice } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { currentPagePath } from '../form-state.ts';
import { longDate } from './record-layout.ts';
import { postForm } from './widgets.ts';

/** "Saved. Relationship review logged; next review Dec 3, 2027. Undo", on the company page. */
function reviewNotice(query: URLSearchParams): SafeHtml {
  const receipt = query.get('receipt') ?? '';
  const next = query.get('next');
  const back = new URL(currentPagePath() ?? '/', 'http://local').pathname;
  const when = next && /^\d{4}-\d{2}-\d{2}$/.test(next) ? ` Next review ${longDate(next)}.` : '';
  const undo = receipt
    ? postForm(
        `/reviews/${encodeURIComponent(receipt)}/undo`,
        'Undo',
        [html`<input type="hidden" name="returnTo" value="${back}" />`],
        undefined,
        { small: true },
      )
    : '';
  return html`<div class="notice board-notice" role="status">
    <span>Saved. Relationship review logged.${when}</span> ${undo}
  </div>`;
}

registerSavedNotice('review', reviewNotice);
registerSavedNotice(
  'reviewUndone',
  () =>
    html`<p class="notice" role="status">
      Undone. The review and its date change are back as they were.
    </p>`,
);
registerSavedNotice(
  'reviewDate',
  () => html`<p class="notice" role="status">Saved. Next review date changed.</p>`,
);
