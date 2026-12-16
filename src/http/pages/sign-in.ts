import { csrfField, html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { icon } from '../icons.ts';
import { panel } from './record-layout.ts';

/** The mark and one line above the sign-in card. */
const SIGN_BRAND = html`<p class="sign-brand">
    <span class="mark" aria-hidden="true">${icon('bank')}</span>
  </p>
  <p class="sign-tagline">Business banking relationships, in one place.</p>`;

function signPanel(body: SafeHtml): SafeHtml {
  return html`${SIGN_BRAND}${panel(body)}`;
}

/** The public sign-in page. `logoutUrl` is Microsoft's sign-out address, shown after signing out. */
export function signInPage(returnTo: string, logoutUrl: string, signedOut = false): SafeHtml {
  const start = `/auth/start?returnTo=${encodeURIComponent(returnTo)}`;
  return layout(
    'Sign in',
    signPanel(
      html`<h1>Business CRM</h1>
        ${signedOut ? html`<p class="muted">You are signed out.</p>` : ''}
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

type DemoPerson = { id: string; name: string; role: string };

/** Demo mode's sign-in: pick a sample user. Nothing here is a real account. */
export function demoSignInPage(
  people: DemoPerson[],
  needsCode = false,
  wrongCode = false,
): SafeHtml {
  const codeField = needsCode
    ? html`<label class="field"
        >Access code
        <input type="password" name="code" required autocomplete="off" />
      </label>`
    : '';
  const choices = people.map(
    (person) =>
      html`<li>
        <form method="post" action="/sign-in/demo">
          ${csrfField()} ${codeField}
          <input type="hidden" name="user" value="${person.id}" />
          <button class="button" type="submit">${person.name}</button>
          <span class="muted">${person.role}</span>
        </form>
      </li>`,
  );
  return layout(
    'Sign in',
    signPanel(
      html`<h1>Business CRM demo</h1>
        <p>Pick a sample user. Everything here is fictional test data.</p>
        ${
          needsCode
            ? html`<p class="muted">
                Enter the access code you were given beside the user you pick.
              </p>`
            : ''
        }
        ${wrongCode ? html`<p class="error" role="alert">That access code is not right.</p>` : ''}
        <ul class="demo-users">
          ${choices}
        </ul>`,
    ),
  );
}
