import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { panel } from './record-layout.ts';

/** The public sign-in page. `logoutUrl` is Microsoft's sign-out address, shown after signing out. */
export function signInPage(returnTo: string, logoutUrl: string): SafeHtml {
  const start = `/auth/start?returnTo=${encodeURIComponent(returnTo)}`;
  return layout(
    'Sign in',
    panel(
      html`<h1>Business CRM</h1>
        <p>Sign in with your credit union Microsoft account.</p>
        <p><a class="button" href="${start}">Sign in with Microsoft</a></p>
        <p><a href="${logoutUrl}">Also sign out of Microsoft on this device</a></p>`,
    ),
  );
}

/** Shown when Microsoft accepted the person but the CRM does not. */
export function refusalPage(message: string): SafeHtml {
  return layout(
    'No access',
    panel(
      html`<h1>No access</h1>
        <p class="error">${message}</p>
        <p><a href="/sign-in">Back to sign in</a></p>`,
    ),
  );
}
