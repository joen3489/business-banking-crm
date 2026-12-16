import { nextTipNumber } from '../form-state.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';

let lastTipNumber = 0;

/** A fresh id for a tip's text: counted per request, or per process outside one. */
function nextTipId(): string {
  const number = nextTipNumber();
  if (number !== undefined) {
    return `tip-${number}`;
  }
  lastTipNumber += 1;
  return `tip-x${lastTipNumber}`;
}

/** The plain words of a label, for the button's name: "What is Weighted?". */
function plainLabel(label: string | SafeHtml): string {
  const text = typeof label === 'string' ? label : label.value.replace(/<[^>]*>/g, '');
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * A word with a small "?" button that shows what it means: on hover, when the button has keyboard
 * focus and when it is tapped, with no script. The button names the word and points at the text
 * with `aria-describedby`; `word` names it when the label is markup. No `title` anywhere, so the browser never shows a second tooltip.
 */
export function tip(label: string | SafeHtml, text: string, word = plainLabel(label)): SafeHtml {
  const id = nextTipId();
  const name = `What is ${word}?`;
  const mark = html`<button
    type="button"
    class="tip-mark"
    aria-label="${name}"
    aria-describedby="${id}"
  >
    ?
  </button>`;
  const bubble = html`<span role="tooltip" id="${id}" class="tip-text">${text}</span>`;
  return html`<span class="tip"><span class="tip-label">${label}</span>${mark}${bubble}</span>`;
}
