import { isMicrosoftUrl } from './trusted-urls.ts';
import { FilesError, NO_ACCESS_MESSAGE, itemUrl, parseItem } from './files.ts';
import type { DriveItem, FilesClient } from './files.ts';

const GRAPH = 'https://graph.microsoft.com/v1.0';

/** Anonymous links are never made: only these two scopes exist here. */
export type ShareScope = 'organization' | 'users';

/** The scope for new links: `CRM_SHARE_SCOPE=users` for named people, otherwise the organization. */
export function shareScope(env: Record<string, string | undefined> = process.env): ShareScope {
  return env.CRM_SHARE_SCOPE?.trim().toLowerCase() === 'users' ? 'users' : 'organization';
}

type Raw = Record<string, unknown>;

function refusal(status: number): FilesError {
  if (status === 401 || status === 403 || status === 404) {
    return new FilesError('no-access', NO_ACCESS_MESSAGE);
  }
  if (status === 429 || status === 503) {
    return new FilesError('busy', 'OneDrive is busy. Try again in a minute.');
  }
  return new FilesError('failed', 'OneDrive did not complete the request.');
}

async function postJson(client: FilesClient, url: string, body: object): Promise<Raw> {
  const response = await client.send(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw refusal(response.status);
  }
  return (await response.json().catch(() => ({}))) as Raw;
}

export type SharedFolder = { item: DriveItem; siteId: string };

/** Turns a pasted SharePoint address into the library's ids, with the admin's own token. */
export async function resolveSharedFolder(
  client: FilesClient,
  address: string,
): Promise<SharedFolder> {
  const encoded = `u!${Buffer.from(address.trim()).toString('base64url')}`;
  const select = 'id,name,webUrl,folder,size,parentReference';
  const response = await client.send(`${GRAPH}/shares/${encoded}/driveItem?$select=${select}`, {});
  if (!response.ok) {
    throw refusal(response.status);
  }
  const raw = (await response.json()) as Raw;
  const item = parseItem(raw);
  if (!item?.isFolder) {
    throw new FilesError('failed', 'That address is not a folder or library in SharePoint.');
  }
  const siteId = (raw.parentReference as Raw | undefined)?.siteId;
  return { item, siteId: typeof siteId === 'string' ? siteId : '' };
}

/**
 * A view link for one file: for everyone in the organization, or only for the named people.
 * Never anonymous. Returns the link's address.
 */
export async function createViewLink(
  client: FilesClient,
  item: DriveItem,
  scope: ShareScope,
  emails: string[],
): Promise<string> {
  const base = itemUrl(item.driveId, item.id);
  const made = await postJson(client, `${base}/createLink`, { type: 'view', scope });
  const link = made.link as Raw | undefined;
  const address = typeof link?.webUrl === 'string' ? link.webUrl : '';
  if (!address.startsWith('https://')) {
    throw refusal(500);
  }
  if (scope === 'users') {
    const recipients = emails.map((email) => ({ email }));
    const permission = encodeURIComponent(String(made.id ?? ''));
    await postJson(client, `${base}/permissions/${permission}/grant`, {
      recipients,
      roles: ['read'],
    });
  }
  return address;
}

/** Starts Microsoft's copy of a folder into another; returns the address to poll. */
export async function startCopy(
  client: FilesClient,
  source: Pick<DriveItem, 'driveId' | 'id'>,
  into: DriveItem,
  name: string,
): Promise<string> {
  const url = `${itemUrl(source.driveId, source.id)}/copy`;
  const response = await client.send(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ parentReference: { driveId: into.driveId, id: into.id }, name }),
  });
  const monitor = response.headers.get('location') ?? '';
  if (response.status !== 202 || !isMicrosoftUrl(monitor)) {
    throw refusal(response.ok ? 500 : response.status);
  }
  return monitor;
}

export type CopyStatus =
  { state: 'working' } | { state: 'failed' } | { state: 'done'; itemId: string };

/** Asks the monitor how a copy is going. The address is pre-authenticated and takes no token. */
export async function copyStatus(client: FilesClient, monitorUrl: string): Promise<CopyStatus> {
  if (!isMicrosoftUrl(monitorUrl)) {
    return { state: 'failed' };
  }
  const response = await client.send(monitorUrl, {}, false).catch(() => null);
  if (!response?.ok) {
    const retry = !response || response.status >= 500;
    return { state: retry ? 'working' : 'failed' };
  }
  const body = (await response.json().catch(() => ({}))) as Raw;
  if (body.status === 'completed' && typeof body.resourceId === 'string') {
    return { state: 'done', itemId: body.resourceId };
  }
  return { state: body.status === 'failed' ? 'failed' : 'working' };
}

/** Whether Graph itself emails the invited person: only with `CRM_SHARE_NOTIFY=1`. */
export function shareNotify(env: Record<string, string | undefined> = process.env): boolean {
  return env.CRM_SHARE_NOTIFY === '1';
}

/**
 * Gives one named account edit permission on a folder. The invitation goes to that account only,
 * needs sign-in, and carries no email from Graph unless `notify` is true.
 */
export async function inviteEditor(
  client: FilesClient,
  folder: Pick<DriveItem, 'driveId' | 'id'>,
  email: string,
  notify = shareNotify(),
): Promise<void> {
  await postJson(client, `${itemUrl(folder.driveId, folder.id)}/invite`, {
    recipients: [{ email }],
    roles: ['write'],
    requireSignIn: true,
    sendInvitation: notify,
  });
}
