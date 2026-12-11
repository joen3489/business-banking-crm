import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { submittedForm } from '../form-state.ts';
import { icon } from '../icons.ts';
import { pageHeader } from './layout-widgets.ts';
import { formatCents } from '../../money.ts';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Jan 31, 2027" from an ISO date; anything else is shown as given. */
export function longDate(iso: string | null): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso ?? '');
  if (!match) {
    return iso ?? '';
  }
  return `${MONTHS[Number(match[2]) - 1]} ${Number(match[3])}, ${match[1]}`;
}

/** Whole days from one ISO date to another (negative when `to` is earlier). */
export function daysUntil(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
}

/** "Investor accounts / Avery Alder", with the first part linking back to the list. */
export function breadcrumb(parent: string, href: string, name: string): SafeHtml {
  return html`<nav class="breadcrumb" aria-label="Breadcrumb">
    <a href="${href}">${parent}</a> / ${name}
  </nav>`;
}

type RecordHeader = {
  collection: { label: string; href: string };
  title: string;
  subtitle?: string | SafeHtml;
  actions?: SafeHtml | SafeHtml[];
  badge?: SafeHtml;
  symbol?: string;
};

export function recordHeader({
  collection,
  title,
  subtitle,
  actions,
  badge,
  symbol,
}: RecordHeader): SafeHtml {
  return html`<header class="record-header">
    ${breadcrumb(collection.label, collection.href, title)}
    ${pageHeader(title, subtitle, actions, badge, symbol ? html`<span class="record-symbol">${icon(symbol)}</span>` : undefined)}
  </header>`;
}

/** A list record with its primary link and optional identifying context. */
export function recordIdentity(href: string, title: string, context?: string): SafeHtml {
  return html`<a class="record-identity" href="${href}">${title}</a
    >${context ? subline(context) : ''}`;
}

/** The wide main column and the narrow side column of a record page. */
export function recordColumns(main: SafeHtml | SafeHtml[], side: SafeHtml | SafeHtml[]): SafeHtml {
  return html`<div class="record">
    <div class="record-main">${main}</div>
    <div class="record-side">${side}</div>
  </div>`;
}

/** A line of smaller grey text under a cell's main content. */
export function subline(text: unknown): SafeHtml {
  return html`<div class="sub">${text}</div>`;
}

export type SummaryItem = { label: string; value: string | SafeHtml; strong?: boolean };

/** Label and value pairs in two columns. */
export function summaryList(items: SummaryItem[]): SafeHtml {
  const rows = items.map(
    (item) =>
      html`<div class="${item.strong ? 'strong' : ''}">
        <dt>${item.label}</dt>
        <dd>${item.value}</dd>
      </div>`,
  );
  return html`<dl class="summary">${rows}</dl>`;
}

export const money = (cents: number | null | undefined): string =>
  cents === null || cents === undefined ? '' : formatCents(cents);

type AddDetails = {
  /** The anchor id, so an action button can link to it. */
  id: string;
  summary: string;
  /** The action of the form inside, used to keep the section open after a failed submit. */
  formAction: string;
  body: SafeHtml;
  /** Open because the page was asked to (`?add=<id>`). */
  requested?: boolean;
};

/** A collapsed section holding a form. It opens when the form just failed or the page asked for it. */
export function addDetails(options: AddDetails): SafeHtml {
  const open = options.requested === true || submittedForm(options.formAction) !== undefined;
  return html`<details class="add" id="${options.id}" ${open ? 'open' : ''}>
    <summary>${options.summary}</summary>
    ${options.body}
  </details>`;
}

/** A one-line row for a section with nothing in it, with its add action folded in beside it. */
export function emptyRow(message: string, action?: SafeHtml | ''): SafeHtml {
  return html`<section class="card empty-row">
    <span class="empty-message">${message}</span>
    ${action ? html`<div class="empty-action">${action}</div>` : ''}
  </section>`;
}

/** A card around a section that brings its own heading. */
export function panel(body: SafeHtml): SafeHtml {
  return html`<section class="card"><div class="card-body">${body}</div></section>`;
}
