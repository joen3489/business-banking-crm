import { cookieHeader, cookiesAreSecure } from '../auth/cookies.ts';
import { readCookie } from '../auth/sessions.ts';
import type { CurrentSession } from '../auth/sessions.ts';
import { AppError } from '../errors.ts';
import { html } from './html.ts';
import type { SafeHtml } from './html.ts';
import { redirect } from './forms.ts';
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

/** Sets the page's theme attribute. System leaves it alone, so the browser's setting decides. */
export function applyTheme(body: string, theme: ThemeChoice): string {
  return theme === 'system' ? body : body.replace(THEME_DEFAULT_ATTRIBUTE, `data-theme="${theme}"`);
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
