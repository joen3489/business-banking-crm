import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { runCommand } from '../commands/index.ts';
import { cookieHeader, cookiesAreSecure } from '../auth/cookies.ts';
import { readCookie } from '../auth/sessions.ts';
import type { CurrentSession } from '../auth/sessions.ts';
import { AppError } from '../errors.ts';
import { html } from './html.ts';
import type { SafeHtml } from './html.ts';
import { redirect } from './forms.ts';
import { THEME_COLOR_DARK, THEME_COLOR_LIGHT } from './pwa.ts';
import type { Route, RouteContext, RouteResult } from './router.ts';

export const THEME_COOKIE = 'crm_theme';
const ONE_YEAR_SECONDS = 365 * 24 * 60 * 60;

export const THEME_CHOICES = ['light', 'dark', 'system'] as const;
export type ThemeChoice = (typeof THEME_CHOICES)[number];

/** The `data-theme` value `layout` writes; the response step swaps it for a person's choice. */
export const THEME_DEFAULT_ATTRIBUTE = 'data-theme="system"';

function isThemeChoice(value: unknown): value is ThemeChoice {
  return THEME_CHOICES.includes(value as ThemeChoice);
}

/** A person's saved choice; anything missing or unknown means System. */
export function themeOf(cookieHeaderValue: string | undefined): ThemeChoice {
  const value = readCookie(cookieHeaderValue, THEME_COOKIE);
  return isThemeChoice(value) ? value : 'system';
}

/**
 * The theme to show: the account's saved choice when it has one, else the cookie (which also serves
 * the sign-in page). A cookie set before the account saved anything is adopted by the first save.
 */
export function themeFor(
  db: DatabaseSync,
  session: CurrentSession | null,
  cookieHeaderValue: string | undefined,
): ThemeChoice {
  return accountTheme(db, session) ?? themeOf(cookieHeaderValue);
}

/** The account's saved choice; a database that cannot answer never stops a page. */
function accountTheme(db: DatabaseSync, session: CurrentSession | null): ThemeChoice | null {
  if (!session) {
    return null;
  }
  try {
    const row = db
      .prepare('SELECT theme FROM user_preferences WHERE user_id = ?')
      .get(session.actor.id) as { theme: string } | undefined;
    return row && isThemeChoice(row.theme) ? row.theme : null;
  } catch {
    return null;
  }
}

const THEME_META = /<meta\s+name="theme-color"[^>]*?prefers-color-scheme:\s*(light|dark)\)"\s*\/>/g;

/**
 * Sets the page's theme attribute and the browser bar color to match. System leaves both alone, so
 * the browser's setting decides; a chosen theme keeps one `theme-color` tag, without a media query.
 */
export function applyTheme(body: string, theme: ThemeChoice): string {
  if (theme === 'system') {
    return body;
  }
  const color = theme === 'dark' ? THEME_COLOR_DARK : THEME_COLOR_LIGHT;
  return body
    .replace(THEME_DEFAULT_ATTRIBUTE, `data-theme="${theme}"`)
    .replace(THEME_META, (_tag, scheme: string) =>
      scheme === theme ? `<meta name="theme-color" content="${color}" />` : '',
    );
}

const LABELS: Record<ThemeChoice, string> = { light: 'Light', dark: 'Dark', system: 'System' };

/** Three buttons in the account menu; a plain form post, no script. */
export function themeForm(session: CurrentSession, path: string, theme: ThemeChoice): SafeHtml {
  return html`<form class="theme-choice" method="post" action="/me/theme">
    <input type="hidden" name="_csrf" value="${session.csrfToken}" />
    <input type="hidden" name="returnTo" value="${path}" />
    <span class="user-role" id="theme-label">Theme</span>
    <span class="segmented" role="group" aria-labelledby="theme-label">
      ${THEME_CHOICES.map(
        (choice) =>
          html`<button
            type="submit"
            name="theme"
            value="${choice}"
            aria-pressed="${choice === theme ? 'true' : 'false'}"
          >
            ${LABELS[choice]}
          </button>`,
      )}
    </span>
  </form>`;
}

/** Only a path on this site: a leading slash and no second slash or backslash after it. */
function safeReturn(value: string | null): string {
  return value && /^\/(?![/\\])/.test(value) ? value : '/';
}

async function setThemeRoute(context: RouteContext): Promise<RouteResult> {
  const form = new URLSearchParams(await context.readBody());
  const choice = form.get('theme');
  if (!isThemeChoice(choice)) {
    throw new AppError(400, 'Choose Light, Dark or System');
  }
  if (context.session) {
    runCommand(context.db, context.actor, {
      command: 'user.setTheme',
      idempotencyKey: randomUUID(),
      input: { theme: choice },
    });
  }
  const cookie = cookieHeader(THEME_COOKIE, choice, {
    path: '/',
    maxAgeSeconds: choice === 'system' ? 0 : ONE_YEAR_SECONDS,
    secure: cookiesAreSecure(context.auth),
  });
  const result = redirect(safeReturn(form.get('returnTo')));
  return { ...result, headers: { ...result.headers, 'Set-Cookie': cookie } };
}

export const themeRoutes: Route[] = [
  { method: 'POST', pattern: '/me/theme', handler: setThemeRoute },
];
