import { html } from './html.ts';
import type { SafeHtml } from './html.ts';

const WEB_ADDRESS = /(https:\/\/[^\s<>"]+)/g;

/** A line of text with each https address made a link; everything else is escaped text. */
function lineHtml(line: string): SafeHtml[] {
  return line
    .split(WEB_ADDRESS)
    .map((part, index) => (index % 2 === 1 ? html`<a href="${part}">${part}</a>` : html`${part}`));
}

function paragraphHtml(paragraph: string): SafeHtml {
  const lines = paragraph
    .split('\n')
    .flatMap((line, index) => (index === 0 ? [lineHtml(line)] : [[html`<br />`], lineHtml(line)]));
  return html`<p>${lines}</p>`;
}

/** Plain text as simple, escaped HTML: blank lines make paragraphs, single line breaks make <br>. */
export function bodyToHtml(text: string): string {
  const paragraphs = text
    .replace(/\r\n?/g, '\n')
    .split(/\n{2,}/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean);
  return html`${paragraphs.map(paragraphHtml)}`.toString();
}
