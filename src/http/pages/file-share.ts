import type { ShareScope } from '../../microsoft/files-share.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { filesActionPath } from './files-panel.ts';
import type { FolderObject } from '../files-data.ts';
import { companyPath, contactPath, dealPath } from '../paths.ts';
import { card, pageHeader } from './layout-widgets.ts';
import { postForm, textField } from './widgets.ts';

type Shared = { object: FolderObject; recordId: string; fileName: string };

const RECORD_PATHS = { deal: dealPath, company: companyPath, contact: contactPath };
const recordPath = (shared: Shared, suffix = '') =>
  RECORD_PATHS[shared.object](shared.recordId, suffix);

const backLink = (shared: Shared) =>
  html`<a href="${recordPath(shared)}#files">Back to the ${shared.object}</a>`;

function scopeNote(scope: ShareScope): string {
  return scope === 'users'
    ? 'Only the people you name can open the link, and they can only view the file.'
    : 'Anyone in the credit union with the link can view the file. The link is never public.';
}

/** The confirmation page before a link is made. */
export function sharePage(shared: Shared, itemId: string, scope: ShareScope): SafeHtml {
  const people =
    scope === 'users'
      ? [
          textField('Email addresses (separate with commas)', 'people', '', {
            required: true,
            max: 500,
          }),
        ]
      : [];
  const form = postForm(
    filesActionPath(shared.object, shared.recordId, 'share'),
    'Create link',
    [html`<input type="hidden" name="item" value="${itemId}" />`, ...people],
    undefined,
    { variant: 'primary' },
  );
  return html`${pageHeader('Share a file', shared.fileName)}
  ${card(
    'View link',
    html`<p>${scopeNote(scope)}</p>
      ${form}
      <p>${backLink(shared)}</p>`,
  )}`;
}

/** The link that was made, to copy or to put in an email. */
export function shareDonePage(shared: Shared, address: string, people: string): SafeHtml {
  const query = new URLSearchParams({ insertName: shared.fileName, insertUrl: address });
  const compose = `${recordPath(shared, '/email')}?${query.toString()}`;
  const who = people ? `with ${people}` : 'with people in the credit union';
  return html`${pageHeader('Link ready', `${shared.fileName} shared ${who}`)}
  ${card(
    'View link',
    html`<p>The timeline on the ${shared.object} now says you shared this file.</p>
      <label
        >Link to copy
        <input type="text" readonly value="${address}" />
      </label>
      <p>
        <a class="button secondary small" href="${compose}">Insert in an email</a>
        ${backLink(shared)}
      </p>`,
  )}`;
}
