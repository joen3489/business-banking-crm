import { csrfField, html, layout } from './html.ts';
import type { SafeHtml } from './html.ts';
import { panel } from './pages/record-layout.ts';

export function errorPage(status: number, message: string): SafeHtml {
  return layout(
    `Error ${status}`,
    panel(
      html`<h1>Error ${status}</h1>
        <p class="error">${message}</p>`,
    ),
  );
}

export function forbiddenPage(): SafeHtml {
  return layout(
    'No access',
    panel(
      html`<h1>No access</h1>
        <p class="error">You don't have access to this page.</p>
        <p><a class="button primary" href="/">Back to Today</a></p>
        <form method="post" action="/sign-out">
          ${csrfField()}
          <button type="submit">Sign out</button>
        </form>`,
    ),
  );
}
