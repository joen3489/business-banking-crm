import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { safeReturnTo } from '../../auth/entra.ts';
import { currentPagePath, submittedForm } from '../form-state.ts';
import { icon } from '../icons.ts';
import { pageHeader } from './layout-widgets.ts';
import { tip } from './tip.ts';
import { formatCents, formatWholeDollars } from '../../money.ts';
import { dateText } from '../../domain/time-format.ts';

/** "Jan 31, 2027" from an ISO date; anything else is shown as given. */
export function longDate(iso: string | null): string {
  return dateText(iso);
}

/** Whole days from one ISO date to another (negative when `to` is earlier). */
export function daysUntil(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
}

/** One step of a breadcrumb: a label and the page it opens. */
export type Crumb = { label: string; href: string };

/** A parent record and the list it belongs to, e.g. Companies and the deal's company. */
export type CrumbParent = { collection: Crumb; record: Crumb };

/**
 * "Companies / Tallgrass Farm Supply / Term loan": the list, then the parent record when the caller
 * knows one the viewer may see, then this page. A hidden parent is passed as null and never named.
 */
export function breadcrumb(
  parent: string,
  href: string,
  name: string,
  middle?: Crumb | null,
): SafeHtml {
  const step = middle ? html` / <a href="${middle.href}">${middle.label}</a>` : '';
  return html`<nav class="breadcrumb" aria-label="Breadcrumb">
    <a href="${href}">${parent}</a>${step} / <span aria-current="page">${name}</span>
  </nav>`;
}

/** "Deal · Riverside expansion": the browser title of a record page names its kind first. */
export function recordTitle(kind: string, name: string): string {
  return `${kind} · ${name}`;
}

/** Where Cancel on a new-record form goes: the page that sent the banker here, else the list. */
export function cancelHref(list: string): string {
  const asked = new URL(currentPagePath() ?? '/', 'http://local').searchParams.get('returnTo');
  return asked !== null && safeReturnTo(asked) === asked ? asked : list;
}

/** The Cancel link drawn beside a new-record form's Create button. */
export function cancelLink(list: string): SafeHtml {
  return html`<a class="button tertiary" href="${cancelHref(list)}">Cancel</a>`;
}

type RecordHeader = {
  collection: Crumb;
  /** The record this one hangs from; its list then leads the crumb instead of `collection`. */
  parent?: CrumbParent | null;
  title: string;
  subtitle?: string | SafeHtml;
  actions?: SafeHtml | SafeHtml[];
  badge?: SafeHtml;
  symbol?: string;
};

export function recordHeader({
  collection,
  parent,
  title,
  subtitle,
  actions,
  badge,
  symbol,
}: RecordHeader): SafeHtml {
  return html`<header class="record-header">
    ${
      parent
        ? breadcrumb(parent.collection.label, parent.collection.href, title, parent.record)
        : breadcrumb(collection.label, collection.href, title)
    }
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

/** `hint` explains the label in a hover tip; `wide` gives the pair a full row. */
export type SummaryItem = {
  label: string;
  value: string | SafeHtml;
  strong?: boolean;
  hint?: string;
  /** Takes a whole row of the grid, for a long value such as a deal's next step. */
  wide?: boolean;
};

/** Label and value pairs in two columns. */
export function summaryList(items: SummaryItem[]): SafeHtml {
  const rows = items.map(
    (item) =>
      html`<div class="${[item.strong ? 'strong' : '', item.wide ? 'wide' : ''].join(' ').trim()}">
        <dt>${item.hint ? tip(item.label, item.hint) : item.label}</dt>
        <dd>${item.value}</dd>
      </div>`,
  );
  return html`<dl class="summary">${rows}</dl>`;
}

/** Whole dollars on a record page: "$620,000". Loan balances keep their cents (`loanMoney`). */
export const money = (cents: number | null | undefined): string =>
  cents === null || cents === undefined ? '' : formatWholeDollars(cents);

/** A loan's amounts keep their cents: "$1,530,000.00". */
export const loanMoney = (cents: number | null | undefined): string =>
  cents === null || cents === undefined ? '' : formatCents(cents);

type AddDetails = {
  /** The anchor id, so an action button can link to it. */
  id: string;
  summary: string;
  /** The action of the form inside, used to keep the section open after a failed submit. */
  formAction: string;
  body: SafeHtml;
  /** Open because the caller asked; the page also opens it for `?add=<id>`, which the action bar links to. */
  requested?: boolean;
};

/** A collapsed section holding a form. It opens when the form just failed or the page asked for it. */
export function addDetails(options: AddDetails): SafeHtml {
  const asked = new URL(currentPagePath() ?? '/', 'http://local').searchParams.get('add');
  const open =
    options.requested === true ||
    asked === options.id ||
    submittedForm(options.formAction) !== undefined;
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
