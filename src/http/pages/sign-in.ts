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

export type DemoSignInOptions = {
  /** An access code is set and has not been accepted yet: ask for it and list nobody. */
  needsCode?: boolean;
  wrongCode?: boolean;
  /** Minutes left of a lockout after too many wrong codes. */
  lockedMinutes?: number;
  /** After a right code: proves it on each user button in place of the code. */
  ticket?: string;
};

function codeForm(options: DemoSignInOptions): SafeHtml {
  const notice = options.lockedMinutes
    ? html`<p class="error" role="alert">
        Too many wrong codes. Try again in ${options.lockedMinutes} minutes.
      </p>`
    : options.wrongCode
      ? html`<p class="error" role="alert">That access code is not right.</p>`
      : '';
  return html`<p>Enter the access code you were given, then pick a sample user.</p>
    ${notice}
    <form method="post" action="/sign-in/demo">
      ${csrfField()}
      <label class="field"
        >Access code
        <input type="password" name="code" required autocomplete="off" />
      </label>
      <button class="button" type="submit">Continue</button>
    </form>`;
}

/** Demo mode's sign-in: pick a sample user. Nothing here is a real account. */
export function demoSignInPage(people: DemoPerson[], options: DemoSignInOptions = {}): SafeHtml {
  const ticket = options.ticket
    ? html`<input type="hidden" name="ticket" value="${options.ticket}" />`
    : '';
  const choices = people.map(
    (person) =>
      html`<li>
        <form method="post" action="/sign-in/demo">
          ${csrfField()} ${ticket}
          <input type="hidden" name="user" value="${person.id}" />
          <button class="button" type="submit">${person.name}</button>
          <span class="muted">${person.role}</span>
        </form>
      </li>`,
  );
  const body = options.needsCode
    ? codeForm(options)
    : html`<p>Pick a sample user. Everything here is fictional test data.</p>
        <ul class="demo-users">
          ${choices}
        </ul>`;
  return layout(
    'Sign in',
    signPanel(
      html`<h1>Business CRM demo</h1>
        ${body}`,
    ),
  );
}
