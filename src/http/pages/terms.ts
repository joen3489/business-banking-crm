import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';

/** One plain line for each forecast word, shown wherever the word appears. */
export const TERMS = {
  weighted:
    "Weighted: each deal's amount times its stage's chance to close, added up. A rough guide to what will close.",
  coverage:
    'Coverage: open deals (commit, best case and pipeline) divided by the part of the goal still to win. 2.0x means twice what is needed.',
  commit: 'Commit: deals you expect to close in the period.',
  bestCase: 'Best case: deals that could close in the period if things go well.',
  pipeline:
    'Pipeline: other open deals expected to close in the period, not yet commit or best case.',
  omitted: 'Omitted: left out of the forecast, such as long shots.',
} as const;

export type Term = keyof typeof TERMS;

/** The word with its explanation on hover and on touch: `<abbr title>`. */
export function termLabel(term: Term, label: string): SafeHtml {
  return html`<abbr title="${TERMS[term]}">${label}</abbr>`;
}

/** The explanations as short lines under a table or a form. */
export function glossary(terms: readonly Term[]): SafeHtml {
  return html`<ul class="glossary muted">
    ${terms.map((term) => html`<li>${TERMS[term]}</li>`)}
  </ul>`;
}
