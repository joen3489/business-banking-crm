import type { DriveItem } from '../../microsoft/files.ts';
import { isMicrosoftUrl } from '../../microsoft/trusted-urls.ts';
import { csrfField, html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath, contactPath, dealPath } from '../paths.ts';
import type { ChecklistEntry, Crumb, FilesState, FolderLink, FolderObject } from '../files-data.ts';
import { icon } from '../icons.ts';
import { card, pill } from './layout-widgets.ts';
import { emptyRow, longDate } from './record-layout.ts';
import { postForm, table } from './widgets.ts';
import { configuredDateOf } from '../../dates.ts';

const PATHS = { deal: dealPath, company: companyPath, contact: contactPath };

export const filesActionPath = (object: FolderObject, id: string, verb: string) =>
  PATHS[object](id, `/files/${verb}`);

/** The notices a redirect after an upload can carry, in fixed words. */
export const FILES_NOTICES: Record<string, string> = {
  uploaded: 'File uploaded.',
  'no-file': 'Choose a file to upload.',
  'too-large': 'Files over 100 MB cannot be uploaded here. Add them in OneDrive directly.',
  'no-access': 'No access in OneDrive',
  busy: 'OneDrive is busy. Try again in a minute.',
  'bad-name': 'Give the file a name.',
  'sensitive-name':
    'The file name looks like an account, routing or Social Security number. Rename the file; the CRM never stores it.',
  failed: 'The upload did not finish. Try again.',
};

export function formatSize(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value < 10 ? 1 : 0)} ${units[unit]}`;
}

type Where = { object: FolderObject; recordId: string };

/** Only a SharePoint or OneDrive address gets the button, whatever an older row holds. */
function openLink(url: string): SafeHtml | '' {
  return isMicrosoftUrl(url)
    ? html`<a class="button secondary small" href="${url}" target="_blank" rel="noopener noreferrer"
        >Open in OneDrive</a
      >`
    : '';
}

function hidden(name: string, value: string): SafeHtml {
  return html`<input type="hidden" name="${name}" value="${value}" />`;
}

function crumbLinks(where: Where, crumbs: Crumb[]): SafeHtml {
  const base = PATHS[where.object](where.recordId);
  const parts = crumbs.map((crumb, index) => {
    const last = index === crumbs.length - 1;
    const href = crumb.id
      ? `${base}?folder=${encodeURIComponent(crumb.id)}#files`
      : `${base}#files`;
    return last ? html`<strong>${crumb.name}</strong>` : html`<a href="${href}">${crumb.name}</a>`;
  });
  const spaced = parts.flatMap((part, index) => (index === 0 ? [part] : [' / ', part]));
  return html`<nav class="file-crumbs" aria-label="Folder path">${spaced}</nav>`;
}

function fileActions(where: Where, item: DriveItem, writable: boolean): SafeHtml {
  const download = filesActionPath(where.object, where.recordId, 'download');
  const browser = item.webUrl.startsWith('https://')
    ? html`<a
        class="button secondary small"
        href="${item.webUrl}"
        target="_blank"
        rel="noopener noreferrer"
        >Open in browser</a
      >`
    : '';
  const share = writable
    ? html`<a
        class="button secondary small"
        href="${filesActionPath(where.object, where.recordId, 'share')}?item=${encodeURIComponent(item.id)}"
        >Share</a
      >`
    : '';
  return html`<a
      class="button secondary small"
      href="${download}?item=${encodeURIComponent(item.id)}"
      >Download</a
    >
    ${browser} ${share}`;
}

function itemRow(where: Where, item: DriveItem, writable: boolean): SafeHtml {
  const base = PATHS[where.object](where.recordId);
  const open = item.isFolder
    ? html`<a href="${base}?folder=${encodeURIComponent(item.id)}#files">${item.name}</a>`
    : item.webUrl.startsWith('https://')
      ? html`<a href="${item.webUrl}" target="_blank" rel="noopener noreferrer">${item.name}</a>`
      : item.name;
  const actions = item.isFolder ? '' : fileActions(where, item, writable);
  const when = item.modifiedAt ? longDate(configuredDateOf(item.modifiedAt)) : '';
  return html`<tr>
    <td>
      <span class="file-name"
        ><span class="file-icon">${icon(item.isFolder ? 'folder' : 'file')}</span>${open}</span
      >
    </td>
    <td>${item.isFolder ? '' : formatSize(item.size)}</td>
    <td>${item.modifiedBy}</td>
    <td>${when}</td>
    <td class="file-actions">${actions}</td>
  </tr>`;
}

function checklistHtml(entries: ChecklistEntry[]): SafeHtml {
  const rows = entries.map(
    (entry) =>
      html`<li class="${entry.done ? 'done' : ''}">
        ${entry.done ? pill('Done', 'good') : pill('Missing', 'warn')} ${entry.label}
      </li>`,
  );
  return html`<ul class="file-checklist" aria-label="Document checklist">
    ${rows}
  </ul>`;
}

function uploadForm(where: Where, current: DriveItem, root: boolean): SafeHtml {
  const base = filesActionPath(where.object, where.recordId, 'upload');
  const action = root ? base : `${base}?folder=${encodeURIComponent(current.id)}`;
  return html`<form
    class="file-upload"
    method="post"
    action="${action}"
    enctype="multipart/form-data"
  >
    ${csrfField()}
    <label>Add a file to ${current.name}<input type="file" name="file" required /></label>
    <button type="submit">Upload</button>
  </form>`;
}

function headerRow(where: Where, link: FolderLink, writable: boolean, showName = true): SafeHtml {
  const unlink = writable
    ? postForm(
        filesActionPath(where.object, where.recordId, 'unlink'),
        'Unlink',
        [],
        link.version,
        {
          confirm: true,
        },
      )
    : '';
  return html`<div class="file-header">
    ${showName ? html`<strong>${link.name}</strong>` : ''}
    <div class="actions">${openLink(link.web_url)} ${unlink}</div>
  </div>`;
}

function listingBody(where: Where, state: FilesState & { kind: 'listing' }, writable: boolean) {
  const rows = state.items.map((item) => itemRow(where, item, writable));
  const grid = table(
    ['Name', 'Size', 'Modified by', 'Modified', 'Actions'],
    rows,
    'This folder is empty.',
    [2],
  );
  const root = state.crumbs.length === 1;
  return html`${headerRow(where, state.link, writable, false)} ${crumbLinks(where, state.crumbs)}
  ${state.checklist ? checklistHtml(state.checklist) : ''} ${grid}
  ${writable ? uploadForm(where, state.current, root) : ''}`;
}

function findForm(where: Where, query: string): SafeHtml {
  const base = PATHS[where.object](where.recordId);
  return html`<form class="file-find" method="get" action="${base}">
    <label
      >Find a folder in your OneDrive<input type="text" name="findFolder" value="${query}"
    /></label>
    <button type="submit">Find</button>
  </form>`;
}

function pickRow(where: Where, item: DriveItem): SafeHtml {
  const link = postForm(filesActionPath(where.object, where.recordId, 'link'), 'Link folder', [
    hidden('driveId', item.driveId),
    hidden('itemId', item.id),
  ]);
  return html`<li>${item.name} ${link}</li>`;
}

function unlinkedBody(where: Where, state: FilesState & { kind: 'unlinked' }, writable: boolean) {
  if (!writable) {
    return html`<p>No folder is linked yet.</p>`;
  }
  const offline = notConnected(state, writable);
  if (offline) {
    return html`<p>${offline}.</p>
      ${connectionLink()}`;
  }
  const label = where.object === 'deal' ? 'Create deal folder' : 'Create folder';
  const create = postForm(filesActionPath(where.object, where.recordId, 'create'), label, []);
  const picks = state.picks.map((item) => pickRow(where, item));
  const results = state.query
    ? picks.length > 0
      ? html`<ul class="file-picks">
          ${picks}
        </ul>`
      : html`<p>No folders match.</p>`
    : '';
  return html`<p>No folder is linked yet.</p>
    ${create}${findForm(where, state.query)}${results}`;
}

function libraryLink(): SafeHtml {
  return html`<p class="muted"><a href="/library">Team Library</a></p>`;
}

/** The one line a writer sees while Outlook is not connected, or null when files can be listed. */
function notConnected(state: FilesState, writable: boolean): string | null {
  if (!writable || state.kind !== 'unlinked' || state.access === 'ok') {
    return null;
  }
  return state.access === 'reconnect'
    ? 'Reconnect Outlook to turn on files'
    : 'Connect Outlook to see files';
}

function connectionLink(): SafeHtml {
  return html`<p><a href="/me/outlook">Go to your Outlook connection</a></p>`;
}

/** The Files card for a record, drawn from what `loadFilesState` found. */
export function filesCard(
  where: Where,
  state: FilesState,
  writable: boolean,
  notice: string | null,
  handoff: SafeHtml | '' = '',
): SafeHtml {
  const note = notice ? html`<p class="notice" role="status">${notice}</p>` : '';
  const offline = notConnected(state, writable);
  if (offline && !note && !handoff) {
    return html`<div id="files">
      ${emptyRow(offline, html`${connectionLink()}${libraryLink()}`)}
    </div>`;
  }
  let body: SafeHtml;
  if (state.kind === 'listing') {
    body = listingBody(where, state, writable);
  } else if (state.kind === 'message') {
    const reconnect = state.reconnect ? connectionLink() : '';
    body = html`${headerRow(where, state.link, writable)}
      <p>${state.text}</p>
      ${reconnect}`;
  } else {
    body = unlinkedBody(where, state, writable);
  }
  return html`<div id="files">
    ${card('Files', html`${note}${handoff}${body}${libraryLink()}`)}
  </div>`;
}
