import { STYLESHEET_URL } from './static-assets.ts';
import { companyPath, contactPath } from './paths.ts';
import { currentBanner, currentPagePath } from './form-state.ts';
import {
  MANIFEST_URL,
  SMALL_ICON_URL,
  THEME_COLOR_DARK,
  THEME_COLOR_LIGHT,
  TOUCH_ICON_URL,
} from './pwa.ts';

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export class SafeHtml {
  readonly value: string;

  constructor(value: string) {
    this.value = value;
  }

  toString(): string {
    return this.value;
  }
}

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ESCAPES[char] ?? char);
}

function render(value: unknown): string {
  if (value instanceof SafeHtml) {
    return value.value;
  }
  if (Array.isArray(value)) {
    return value.map(render).join('');
  }
  if (value === null || value === undefined || value === false) {
    return '';
  }
  return escapeHtml(String(value));
}

export function html(strings: TemplateStringsArray, ...values: unknown[]): SafeHtml {
  let out = strings[0] ?? '';
  values.forEach((value, index) => {
    out += render(value) + (strings[index + 1] ?? '');
  });
  return new SafeHtml(out);
}

/** Written into every form; the response step swaps in the session's CSRF token. */
export const CSRF_PLACEHOLDER = '<fa-csrf>';
/** Marks where the response step opens the shell: sidebar and top bar for the role, or a plain frame. */
export const SESSION_CONTROLS_MARKER = '<!--session-controls-->';

export function csrfField(): SafeHtml {
  return new SafeHtml(`<input type="hidden" name="_csrf" value="${CSRF_PLACEHOLDER}" />`);
}

function recordPath(record: { type: 'company' | 'contact'; id: string }): string {
  return record.type === 'company' ? companyPath(record.id) : contactPath(record.id);
}

function formBanner(): SafeHtml | string {
  const banner = currentBanner();
  if (!banner) {
    return '';
  }
  const discard = banner.discardHref
    ? html` <a href="${banner.discardHref}">Discard my edits</a>`
    : '';
  const existing = banner.existing
    ? html` <a href="${recordPath(banner.existing)}">Open the existing ${banner.existing.type}</a>`
    : '';
  return html`<p class="error" role="alert">${banner.message}${existing}${discard}</p>`;
}

type NoticeDraw = (query: URLSearchParams) => SafeHtml;
const SAVED_NOTICES = new Map<string, NoticeDraw>();

/** Lets a module draw the notice for its own `?saved=<name>` marker (it needs more than text). */
export function registerSavedNotice(name: string, draw: NoticeDraw): void {
  SAVED_NOTICES.set(name, draw);
}

/** A page reached right after a write says so (`?saved=log`, or a registered name). */
function savedNotice(): SafeHtml | string {
  const query = new URL(currentPagePath() ?? '/', 'http://local').searchParams;
  const name = query.get('saved') ?? '';
  if (name === 'log') {
    return html`<p class="notice" role="status">Saved.</p>`;
  }
  return SAVED_NOTICES.get(name)?.(query) ?? '';
}

let demoBanner = false;

/** Demo mode puts a strip on every page; createApp sets it once at start. */
export function setDemoBanner(on: boolean): void {
  demoBanner = on;
}

function demoStrip(): SafeHtml | string {
  return demoBanner ? html`<p class="demo-banner" role="note">Demo: fictional test data</p>` : '';
}

/**
 * Every page opens two wrapper divs at the session-controls marker (the response step fills in the
 * sidebar and top bar for the signed-in role) and closes them after `<main>`.
 */
export function layout(title: string, body: SafeHtml): SafeHtml {
  return html`<!doctype html>
    <html lang="en" data-theme="system">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <meta name="theme-color" content="${THEME_COLOR_LIGHT}" media="(prefers-color-scheme: light)" />
        <meta name="theme-color" content="${THEME_COLOR_DARK}" media="(prefers-color-scheme: dark)" />
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-status-bar-style" content="default" />
        <meta name="apple-mobile-web-app-title" content="CRM" />
        <link rel="manifest" href="${MANIFEST_URL}" />
        <link rel="apple-touch-icon" href="${TOUCH_ICON_URL}" />
        <link rel="icon" type="image/png" href="${SMALL_ICON_URL}" />
        <title>${title} · Business CRM</title>
        <link rel="stylesheet" href="${STYLESHEET_URL}" />
      </head>
      <body>
        <a class="skip-link" href="#main">Skip to main content</a>
        ${new SafeHtml(SESSION_CONTROLS_MARKER)}
        <main id="main" tabindex="-1">${formBanner()}${savedNotice()}${body}</main>
        </div></div>
        ${demoStrip()}
      </body>
    </html>`;
}
