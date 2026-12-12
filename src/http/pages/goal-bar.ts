import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';

/** Whole percent of a target reached; 0 when there is no target. */
export function percentOf(actual: number, target: number): number {
  return target > 0 ? Math.round((actual * 100) / target) : 0;
}

/** A bar of progress against a target, drawn with CSS classes in 5 percent steps, past 100 shown full. */
export function progressBar(percent: number): SafeHtml {
  const step = Math.min(20, Math.max(0, Math.round(percent / 5)));
  return html`<span
    class="goal-bar"
    role="progressbar"
    aria-valuemin="0"
    aria-valuemax="100"
    aria-valuenow="${Math.min(100, percent)}"
    aria-label="${percent}% of the target"
    ><span class="goal-bar-fill bar-${step}"></span
  ></span>`;
}
