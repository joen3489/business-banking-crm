import { csrfField, html, layout } from './html.ts';
import type { SafeHtml } from './html.ts';
import { panel } from './pages/record-layout.ts';
import type { Access } from './router.ts';

/** The list each part of the site belongs to, longest prefix first, for the way back from a 404. */
const LISTS: readonly (readonly [string, string])[] = [
  ['/admin/sequences', 'Shared sequences'],
  ['/admin/users', 'Users'],
  ['/admin', 'Settings'],
  ['/companies', 'Companies'],
  ['/contacts', 'Contacts'],
  ['/deals', 'Deals'],
  ['/loans', 'Loans'],
  ['/tasks', 'Tasks'],
  ['/activities', 'Activities'],
  ['/referral-sources', 'Referral sources'],
  ['/members', 'Members'],
  ['/events', 'Networking events'],
  ['/sequences', 'Sequences'],
  ['/prospecting', 'Prospecting'],
  ['/reports', 'Reports'],
  ['/vendors', 'Vendors'],
  ['/meetings', 'Meetings'],
  ['/key-dates', 'Key dates'],
  ['/goals', 'Goals'],
];

/** The list a missing page most likely came from, guessed from its address alone. */
export function listFor(path: string): { label: string; href: string } {
  const found = LISTS.find(([prefix]) => path === prefix || path.startsWith(`${prefix}/`));
  return found ? { href: found[0], label: found[1] } : { href: '/', label: 'Today' };
}

/**
 * A 404 says what usually happened and offers the list and search. It is drawn from the address
 * and the message alone, so a record behind another team's wall reads exactly like a missing one.
 */
function notFoundBody(message: string, path: string): SafeHtml {
  const list = listFor(path);
  return html`<h1>${message}</h1>
    <p>
      It may have been archived, moved or merged into another record. It may belong to another team
      and not be shared with you, or the address may be mistyped.
    </p>
    <p class="actions">
      <a class="button primary" href="${list.href}">Go to ${list.label}</a>
      <a class="button" href="/search">Search</a>
    </p>`;
}

export function errorPage(status: number, message: string, path = '/'): SafeHtml {
  if (status === 404) {
    return layout(message, panel(notFoundBody(message, path)));
  }
  const ask = status === 403 ? html`<p>If you need this, ask your manager or an admin.</p>` : '';
  return layout(
    `Error ${status}`,
    panel(
      html`<h1>Error ${status}</h1>
        <p class="error">${message}</p>
        ${ask}`,
    ),
  );
}

/** Who can do it at each access level, and so who to ask; roles only, never people. */
const WHO_TO_ASK: Record<Access | 'export', string> = {
  public: 'Ask an admin if you need it.',
  staff: 'Ask an admin if you need it.',
  writer: 'Bankers, managers and admins can make changes here. Ask your manager if you need to.',
  manager: 'Only managers and admins can open this page. Ask your manager if you need it.',
  admin: 'Only admins can open this page. Ask an admin if you need it.',
  export: 'An admin decides who may download lists. Ask an admin if you need this one.',
};

export function forbiddenPage(access: Access | 'export' = 'admin'): SafeHtml {
  const sentence = WHO_TO_ASK[access];
  return layout(
    'No access',
    panel(
      html`<h1>No access</h1>
        <p class="error">You don't have access to this page.</p>
        <p>${sentence}</p>
        <p><a class="button primary" href="/">Back to Today</a></p>
        <form method="post" action="/sign-out">
          ${csrfField()}
          <button type="submit">Sign out</button>
        </form>`,
    ),
  );
}
