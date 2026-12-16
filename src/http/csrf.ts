import type { IncomingMessage } from 'node:http';
import { tokensMatch } from '../auth/sessions.ts';
import type { CurrentSession } from '../auth/sessions.ts';
import { AppError } from '../errors.ts';
import { CSRF_PLACEHOLDER, SESSION_CONTROLS_MARKER, html } from './html.ts';
import type { SafeHtml } from './html.ts';
import { sidebar, staffBar } from './nav.ts';
import type { NavCounts } from './nav.ts';
import type { Recents } from './recents.ts';
import type { RouteResult } from './router.ts';
import { applyTheme, themeForm } from './theme.ts';
import type { ThemeChoice } from './theme.ts';

/** Every POST must carry the session's token. */
export async function assertCsrf(
  session: CurrentSession,
  req: IncomingMessage,
  isApi: boolean,
  readBody: () => Promise<string>,
): Promise<void> {
  const header = req.headers['x-csrf-token'];
  const supplied = isApi
    ? Array.isArray(header)
      ? header[0]
      : header
    : new URLSearchParams(await readBody()).get('_csrf');
  if (!supplied || !tokensMatch(supplied, session.csrfToken)) {
    throw new AppError(403, 'Invalid CSRF token');
  }
}

function signOutForm(session: CurrentSession) {
  return session.tokenHash
    ? html`<form class="inline" method="post" action="/sign-out">
        <input type="hidden" name="_csrf" value="${session.csrfToken}" />
        <button class="button secondary" type="submit">Sign out</button>
      </form>`
    : '';
}

/** Opens `shell` and `content`; `layout` closes both after `<main>`. */
function openShell(kind: string, side: SafeHtml | '', topbar: SafeHtml | ''): string {
  return `<div class="shell ${kind}">${side}<div class="content">${topbar}`;
}

/** The sidebar and top bar for a signed-in user, or a plain frame with no session. */
export function sessionControls(
  session: CurrentSession | null,
  path: string,
  counts: NavCounts | null = null,
  searchText = '',
  theme: ThemeChoice = 'system',
  recents: Recents = { names: [], links: [] },
): string {
  if (!session) {
    return openShell('plain', '', '');
  }
  return openShell(
    'staff',
    sidebar(session, path, counts),
    staffBar(session, signOutForm(session), searchText, themeForm(session, path, theme), recents),
  );
}

/** Fills the CSRF token into every form and the sidebar and top bar into the shell. */
export function fillPage(
  result: RouteResult,
  session: CurrentSession | null,
  path: string,
  counts: () => NavCounts | null,
  searchText: string,
  theme: ThemeChoice,
  recents: () => Recents = () => ({ names: [], links: [] }),
): RouteResult {
  if (result.body === undefined || !result.type?.startsWith('text/html')) {
    return result;
  }
  const controls = sessionControls(
    session,
    path,
    session ? counts() : null,
    searchText,
    theme,
    session ? recents() : { names: [], links: [] },
  );
  const token = session?.csrfToken ?? '';
  const body = applyTheme(result.body, theme)
    .replaceAll(CSRF_PLACEHOLDER, () => token)
    .replaceAll(SESSION_CONTROLS_MARKER, () => controls);
  return { ...result, body };
}
