import type { DriveItem } from '../../microsoft/files.ts';
import { csrfField, html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import type { LibraryState, LibrarySettings } from '../library-data.ts';
import { icon } from '../icons.ts';
import { formatSize } from './files-panel.ts';
import { card, pageHeader } from './layout-widgets.ts';
import { longDate } from './record-layout.ts';
import { pickerCard } from './library-picker.ts';
import type { PickerState } from './library-picker.ts';
import { postForm, table, textField } from './widgets.ts';
import { configuredDateOf } from '../../dates.ts';

export const LIBRARY_PATH = '/library';

/** The notices a redirect after a library upload or download can carry, in fixed words. */
export const LIBRARY_NOTICES: Record<string, string> = {
  uploaded: 'File uploaded.',
  'no-file': 'Choose a file to upload.',
  'too-large': 'Files over 100 MB cannot be uploaded here. Add them in SharePoint directly.',
  'no-access': "You don't have access to this folder in SharePoint",
  busy: 'SharePoint is busy. Try again in a minute.',
  'bad-name': 'Give the file a name.',
  failed: 'The upload did not finish. Try again.',
};

function nameCell(item: DriveItem): SafeHtml {
  if (item.isFolder) {
    return html`<a href="${LIBRARY_PATH}?folder=${encodeURIComponent(item.id)}">${item.name}</a>`;
  }
  return item.webUrl.startsWith('https://')
    ? html`<a href="${item.webUrl}" target="_blank" rel="noopener noreferrer">${item.name}</a>`
    : html`${item.name}`;
}

function itemRow(item: DriveItem): SafeHtml {
  const download = item.isFolder
    ? ''
    : html`<a
        class="button secondary small"
        href="${LIBRARY_PATH}/download?item=${encodeURIComponent(item.id)}"
        >Download</a
      >`;
  const when = item.modifiedAt ? longDate(configuredDateOf(item.modifiedAt)) : '';
  return html`<tr>
    <td>
      <span class="file-name"
        ><span class="file-icon">${icon(item.isFolder ? 'folder' : 'file')}</span
        >${nameCell(item)}</span
      >
    </td>
    <td>${item.isFolder ? '' : formatSize(item.size)}</td>
    <td>${item.modifiedBy}</td>
    <td>${when}</td>
    <td class="file-actions">${download}</td>
  </tr>`;
}

function crumbs(state: LibraryState & { kind: 'listing' }): SafeHtml {
  const parts = state.crumbs.map((crumb, index) => {
    if (index === state.crumbs.length - 1) {
      return html`<strong>${crumb.name}</strong>`;
    }
    const href = crumb.id ? `${LIBRARY_PATH}?folder=${encodeURIComponent(crumb.id)}` : LIBRARY_PATH;
    return html`<a href="${href}">${crumb.name}</a>`;
  });
  const spaced = parts.flatMap((part, index) => (index === 0 ? [part] : [' / ', part]));
  return html`<nav class="file-crumbs" aria-label="Folder path">${spaced}</nav>`;
}

function uploadForm(state: LibraryState & { kind: 'listing' }): SafeHtml {
  const root = state.crumbs.length === 1;
  const action = root
    ? `${LIBRARY_PATH}/upload`
    : `${LIBRARY_PATH}/upload?folder=${encodeURIComponent(state.current.id)}`;
  return html`<form
    class="file-upload"
    method="post"
    action="${action}"
    enctype="multipart/form-data"
  >
    ${csrfField()}
    <label>Add a file to ${state.current.name}<input type="file" name="file" required /></label>
    <button type="submit">Upload</button>
  </form>`;
}

function body(state: LibraryState, writable: boolean, admin: boolean): SafeHtml {
  if (state.kind === 'unconfigured') {
    return admin
      ? html`<p>No library is set yet.</p>
          <p><a href="/admin/library">Set the team library</a></p>`
      : html`<p>The team library has not been set up yet. Ask an admin.</p>`;
  }
  if (state.kind === 'message') {
    const link = state.reconnect
      ? html`<p><a href="/me/outlook">Go to your Outlook connection</a></p>`
      : '';
    return html`<p>${state.text}</p>
      ${link}`;
  }
  const rows = state.items.map((item) => itemRow(item));
  const grid = table(
    ['Name', 'Size', 'Modified by', 'Modified', 'Actions'],
    rows,
    'This folder is empty.',
    [2],
  );
  return html`${crumbs(state)} ${grid} ${writable ? uploadForm(state) : ''}`;
}

/** The Team Library page: the shared SharePoint library, listed with the viewer's own access. */
export function libraryPage(
  state: LibraryState,
  access: { writable: boolean; admin: boolean },
  notice: string | null,
): SafeHtml {
  const note = notice ? html`<p class="notice" role="status">${notice}</p>` : '';
  const settings = access.admin
    ? html`<a class="button secondary small" href="/admin/library">Library settings</a>`
    : undefined;
  const open =
    state.kind !== 'unconfigured' && state.library.web_url.startsWith('https://')
      ? html`<a
          class="button secondary small"
          href="${state.library.web_url}"
          target="_blank"
          rel="noopener noreferrer"
          >Open in SharePoint</a
        >`
      : '';
  return html`${pageHeader(
    'Team Library',
    'Marketing, collateral and policy files shared by the team',
    [open, settings ?? ''] as SafeHtml[],
  )}
  ${card('Files', html`${note}${body(state, access.writable, access.admin)}`)}`;
}

/** The admin form that points the CRM at the shared library. */
export function librarySettingsPage(
  current: LibrarySettings | undefined,
  notice: string | null,
  picker: PickerState,
): SafeHtml {
  const note = notice ? html`<p class="notice" role="status">${notice}</p>` : '';
  const now = current
    ? html`<p>
        Now: <strong>${current.name}</strong> (<a href="${LIBRARY_PATH}">open the page</a>)
      </p>`
    : html`<p>No library is set yet.</p>`;
  const form = postForm(
    '/admin/library',
    'Save library',
    [
      textField('SharePoint address of the library or folder', 'address', '', {
        required: true,
        max: 2000,
      }),
    ],
    current?.version,
    { variant: 'primary' },
  );
  return html`${pageHeader('Team Library settings', 'Paste the address of the shared library')}
  ${card(
    'Library',
    html`${note}${now}
      <p class="muted">
        Paste the web address of the SharePoint document library, or of one folder in it, as you see
        it in the browser. The CRM looks it up with your own Microsoft account. Everyone then
        browses it with their own account, so SharePoint permissions decide who sees what.
      </p>
      ${form}`,
  )}
  ${pickerCard(picker, current?.version)}`;
}

/** What the library pages say while `CRM_MS_LIBRARY` is off. Admins are told the setting. */
export function libraryOffPage(admin: boolean): SafeHtml {
  const setting = admin
    ? html`<p class="muted">
        To turn it on, set <code>CRM_MS_LIBRARY=1</code> on the server and restart it. Everyone then
        reconnects Outlook once to approve the library permission.
      </p>`
    : html`<p class="muted">Ask an admin when it will be turned on.</p>`;
  return html`${pageHeader('Team Library', 'Marketing, collateral and policy files')}
  ${card(
    'Files',
    html`<p>The team library is not turned on yet.</p>
      ${setting}`,
  )}`;
}
