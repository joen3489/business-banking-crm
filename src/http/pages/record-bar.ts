import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';

/**
 * The bar under a record's title that stays in view while the page scrolls. Each item is a button,
 * a link or a small form; on a phone the bar is one compact row that scrolls sideways.
 */
export function actionBar(label: string, items: Array<SafeHtml | ''>): SafeHtml {
  return html`<div class="record-bar" role="toolbar" aria-label="${label}">
    ${items.filter((item) => item !== '')}
  </div>`;
}

/** A button-looking link that opens a folded form on the same page (`?add=<id>`, which the section reads). */
export function openFormLink(base: string, formId: string, text: string): SafeHtml {
  return html`<a class="button small" href="${base}?add=${formId}#${formId}">${text}</a>`;
}

/** The bar's "More" fold: the less common actions, which open in a small panel under it. */
export function moreActions(items: SafeHtml): SafeHtml {
  return html`<details class="bar-more">
    <summary class="button small">More</summary>
    <div class="bar-more-body">${items}</div>
  </details>`;
}

/** "Stage 4 of 6" as small segments with the stage name; the segments are decoration. */
export function stageMeter(names: string[], current: number): SafeHtml {
  const segments = names.map(
    (name, index) =>
      html`<i
        class="${index < current ? 'done' : index === current ? 'now' : ''}"
        title="${name}"
      ></i>`,
  );
  const label = `${names[current] ?? ''} (${current + 1} of ${names.length})`;
  return html`<div class="stage-meter" role="img" aria-label="Stage ${label}">
    <span class="segments" aria-hidden="true">${segments}</span>
    <span class="stage-name">${names[current] ?? ''}</span>
  </div>`;
}

export type SectionLink = { id: string; label: string; count?: number };

/** A row of anchor links to the sections of a record page, with counts where a section is a list. */
export function sectionNav(links: SectionLink[]): SafeHtml {
  const items = links.map(
    (link) =>
      html`<a href="#sec-${link.id}"
        >${link.label}${link.count === undefined ? '' : html` <span class="count">${link.count}</span>`}</a
      >`,
  );
  return html`<nav class="section-nav" aria-label="Sections of this page">${items}</nav>`;
}
