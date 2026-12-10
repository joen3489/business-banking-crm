import type { Fetcher } from '../auth/jwks.ts';

const GRAPH = 'https://graph.microsoft.com/v1.0';
const TIMEOUT_MS = 30_000;
const MAX_PAGES = 25;
const SELECT =
  'id,name,size,file,folder,lastModifiedDateTime,lastModifiedBy,webUrl,parentReference';

const DOWNLOAD_KEY = '@microsoft.graph.downloadUrl';

export const NO_ACCESS_MESSAGE = 'No access in OneDrive';

export type FilesErrorKind = 'no-access' | 'busy' | 'too-large' | 'bad-name' | 'failed';

/** A OneDrive problem in plain words; it never carries an id, a token or Graph's own text. */
export class FilesError extends Error {
  readonly kind: FilesErrorKind;

  constructor(kind: FilesErrorKind, message: string) {
    super(message);
    this.name = 'FilesError';
    this.kind = kind;
  }
}

export type DriveItem = {
  driveId: string;
  id: string;
  parentId: string | null;
  name: string;
  isFolder: boolean;
  size: number;
  modifiedAt: string;
  modifiedBy: string;
  webUrl: string;
};

type Raw = Record<string, unknown>;

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** One Graph driveItem as the panel needs it; null when it lacks an id or a drive. */
export function parseItem(raw: Raw, fallbackDrive = ''): DriveItem | null {
  const parent = (raw.parentReference ?? {}) as Raw;
  const driveId = text(parent.driveId) || fallbackDrive;
  const user = ((raw.lastModifiedBy ?? {}) as Raw).user as Raw | undefined;
  if (!text(raw.id) || !driveId) {
    return null;
  }
  return {
    driveId,
    id: text(raw.id),
    parentId: text(parent.id) || null,
    name: text(raw.name),
    isFolder: raw.folder !== undefined,
    size: typeof raw.size === 'number' ? raw.size : 0,
    modifiedAt: text(raw.lastModifiedDateTime),
    modifiedBy: text(user?.displayName),
    webUrl: text(raw.webUrl),
  };
}

function failure(status: number): FilesError {
  if (status === 403 || status === 404 || status === 401) {
    return new FilesError('no-access', NO_ACCESS_MESSAGE);
  }
  if (status === 429 || status === 503) {
    return new FilesError('busy', 'OneDrive is busy. Try again in a minute.');
  }
  return new FilesError('failed', 'OneDrive did not complete the request.');
}

const segment = (value: string) => encodeURIComponent(value);
const itemUrl = (driveId: string, itemId: string) =>
  `${GRAPH}/drives/${segment(driveId)}/items/${segment(itemId)}`;

export type FilesClient = {
  getItem: (driveId: string, itemId: string) => Promise<DriveItem>;
  myRoot: () => Promise<DriveItem>;
  listChildren: (driveId: string, itemId: string, firstPageOnly?: boolean) => Promise<DriveItem[]>;
  createFolder: (parent: DriveItem, name: string) => Promise<DriveItem>;
  searchMyDrive: (query: string) => Promise<DriveItem[]>;
  /** A fresh short-lived download address for one file; null when Graph gives none. */
  downloadUrl: (driveId: string, itemId: string) => Promise<string | null>;
  /** Sends one request; the upload helpers use it. A pre-authenticated URL takes no token. */
  send: (url: string, init: RequestInit, withToken?: boolean) => Promise<Response>;
};

type Core = {
  send: FilesClient['send'];
  getJson: (url: string) => Promise<Raw>;
};

function makeCore(fetcher: Fetcher, accessToken: string): Core {
  const send: Core['send'] = async (url, init, withToken = true) => {
    const headers = new Headers(init.headers);
    if (withToken) {
      headers.set('Authorization', `Bearer ${accessToken}`);
    }
    const signal = init.signal ?? AbortSignal.timeout(TIMEOUT_MS);
    try {
      return await fetcher(url, { ...init, headers, signal });
    } catch {
      throw new FilesError('failed', 'OneDrive could not be reached.');
    }
  };
  const getJson = async (url: string): Promise<Raw> => {
    const response = await send(url, {});
    if (!response.ok) {
      throw failure(response.status);
    }
    return (await response.json()) as Raw;
  };
  return { send, getJson };
}

function toItems(body: Raw, drive: string): DriveItem[] {
  const values = Array.isArray(body.value) ? (body.value as Raw[]) : [];
  return values.flatMap((raw) => parseItem(raw, drive) ?? []);
}

async function itemOf(core: Core, url: string, drive: string): Promise<DriveItem> {
  const item = parseItem(await core.getJson(url), drive);
  if (!item) {
    throw failure(500);
  }
  return item;
}

const childrenUrl = (driveId: string, itemId: string) =>
  `${itemUrl(driveId, itemId)}/children?$select=${SELECT}&$top=200`;

async function pagedChildren(core: Core, url: string, drive: string, firstOnly: boolean) {
  const items: DriveItem[] = [];
  let next: string | null = url;
  for (let page = 0; next && page < MAX_PAGES; page += 1) {
    const body = await core.getJson(next);
    items.push(...toItems(body, drive));
    const link = text(body['@odata.nextLink']);
    next = !firstOnly && link.startsWith(`${GRAPH}/`) ? link : null;
  }
  return items;
}

/** Graph file calls with the given delegated access token, over the injected fetch. */
export function filesClient(fetcher: Fetcher, accessToken: string): FilesClient {
  const core = makeCore(fetcher, accessToken);
  return {
    send: core.send,
    myRoot: () => itemOf(core, `${GRAPH}/me/drive/root?$select=${SELECT}`, ''),
    getItem: (driveId, itemId) =>
      itemOf(core, `${itemUrl(driveId, itemId)}?$select=${SELECT}`, driveId),
    listChildren: (driveId, itemId, firstPageOnly = false) =>
      pagedChildren(core, childrenUrl(driveId, itemId), driveId, firstPageOnly),
    createFolder: (parent, name) => createFolderIn(core, parent, name),
    downloadUrl: async (driveId, itemId) => {
      const body = await core.getJson(`${itemUrl(driveId, itemId)}?$select=id,${DOWNLOAD_KEY}`);
      const address = text(body[DOWNLOAD_KEY]);
      return address.startsWith('https://') ? address : null;
    },
    searchMyDrive: async (query) => {
      const quoted = query.replaceAll("'", "''");
      const url = `${GRAPH}/me/drive/root/search(q='${segment(quoted)}')?$select=${SELECT}&$top=50`;
      return toItems(await core.getJson(url), '').filter((item) => item.isFolder);
    },
  };
}

/** Creates a folder that must not exist yet; an existing folder of that name is reused. */
async function createFolderIn(helpers: Core, parent: DriveItem, name: string) {
  const body = JSON.stringify({
    name,
    folder: {},
    '@microsoft.graph.conflictBehavior': 'fail',
  });
  const response = await helpers.send(`${itemUrl(parent.driveId, parent.id)}/children`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
  });
  if (response.ok) {
    const created = parseItem((await response.json()) as Raw, parent.driveId);
    if (created) {
      return created;
    }
  }
  if (response.status !== 409) {
    throw failure(response.status);
  }
  const siblings = await pagedChildren(
    helpers,
    childrenUrl(parent.driveId, parent.id),
    parent.driveId,
    false,
  );
  const existing = siblings.find(
    (item) => item.isFolder && item.name.toLowerCase() === name.toLowerCase(),
  );
  if (!existing) {
    throw failure(409);
  }
  return existing;
}

export { itemUrl };
