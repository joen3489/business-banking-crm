/**
 * The demo's OneDrive: one in-memory drive per demo user, answered through the same Graph URLs the
 * real client uses. It keeps names and sizes only, never contents, and a drive answers nobody but
 * its owner, so the "No access in OneDrive" panel can be shown. Everything resets with the process.
 */
import { randomUUID } from 'node:crypto';
import { PRODUCTS } from '../domain/vocab.ts';
import { GRAPH_ROOT } from '../mail/graph.ts';
import { dealFolderName } from '../microsoft/files-write.ts';
import { DEMO_DEAL_FOLDERS } from './drive-data.ts';
import { ACCESS_PREFIX } from './graph.ts';
import { DEMO_USERS, SEED_COMPANIES } from './seed-data.ts';
import {
  LIBRARY_EMAIL,
  MONITOR_HOST,
  DemoGrants,
  libraryWebUrl,
  linkResponse,
  seedLibrary,
  startDemoCopy,
} from './library.ts';
import type { CopyResult } from './library.ts';
import { SEED_DEALS } from './seed-data-work.ts';

const DAY_MS = 86_400_000;
const UPLOAD_HOST = 'https://upload.demo.test/session/';
const DOWNLOAD_ROOT = 'https://download.demo.test/personal';
const WEB_ROOT = 'https://onedrive.demo.test/personal';
export const DEMO_PARENT = 'CRM Deals';

export type Item = {
  id: string;
  name: string;
  parent: string | null;
  folder: boolean;
  size: number;
  at: Date;
};

type Session = { parent: string; name: string; size: number; received: number };

export const demoDriveId = (email: string) => `demo-drive-${email}`;
const webUrl = (id: string, email = '') =>
  email === LIBRARY_EMAIL ? libraryWebUrl(id) : `${WEB_ROOT}/${id}`;

/** The name `recordFolder.create` would give a seeded deal. */
export function demoFolderName(dealIndex: number): string {
  const deal = SEED_DEALS[dealIndex];
  const company = SEED_COMPANIES[deal?.company ?? 0]?.name ?? '';
  const product = PRODUCTS.find(([value]) => value === deal?.product)?.[1] ?? '';
  return dealFolderName(company, `${company} ${product}`);
}

/** One user's drive. Seeded the same way every time, so item ids are the same every time. */
export class DemoDrive {
  readonly email: string;
  readonly items = new Map<string, Item>();
  readonly sessions = new Map<string, Session>();
  private counter = 0;

  constructor(email: string, now: Date) {
    this.email = email;
    this.items.set('root', {
      id: 'root',
      name: 'root',
      parent: null,
      folder: true,
      size: 0,
      at: now,
    });
    this.seed(now);
  }

  add(parent: string, name: string, folder: boolean, size: number, at: Date): Item {
    this.counter += 1;
    const id = `item-${this.counter}`;
    const item = { id, name, parent, folder, size, at };
    this.items.set(id, item);
    return item;
  }

  children(parent: string): Item[] {
    return [...this.items.values()].filter((item) => item.parent === parent);
  }

  private seed(now: Date): void {
    if (this.email === LIBRARY_EMAIL) {
      seedLibrary(this, now);
      return;
    }
    const owned = DEMO_DEAL_FOLDERS.filter(
      (entry) => DEMO_USERS.find((user) => user.key === entry.owner)?.email === this.email,
    );
    if (owned.length === 0) {
      return;
    }
    const parent = this.add('root', DEMO_PARENT, true, 0, now);
    for (const entry of owned) {
      const folder = this.add(parent.id, demoFolderName(entry.deal), true, 0, now);
      for (const [subfolder, files] of Object.entries(entry.files)) {
        const sub = this.add(folder.id, subfolder, true, 0, now);
        for (const [name, size, daysAgo] of files) {
          this.add(sub.id, name, false, size, new Date(now.getTime() - daysAgo * DAY_MS));
        }
      }
    }
  }
}

/** Where a seeded deal's folder lives, for the demo seed to link. */
export function demoDealFolder(dealIndex: number) {
  const entry = DEMO_DEAL_FOLDERS.find((candidate) => candidate.deal === dealIndex);
  const email = DEMO_USERS.find((user) => user.key === entry?.owner)?.email ?? '';
  const name = demoFolderName(dealIndex);
  const drive = new DemoDrive(email, new Date());
  const found = [...drive.items.values()].find((item) => item.folder && item.name === name);
  const itemId = found?.id ?? '';
  return { owner: entry?.owner, driveId: demoDriveId(email), itemId, name, webUrl: webUrl(itemId) };
}

const json = (body: unknown, status = 200) => Response.json(body, { status });
const denied = () => json({ error: { code: 'accessDenied' } }, 403);
const missing = () => json({ error: { code: 'itemNotFound' } }, 404);

type Call = {
  /** The drive the URL names. */
  viewer: DemoDrive;
  /** The person asking. */
  mine: DemoDrive;
  item: Item;
  rest: string;
  method: string;
  init: RequestInit | undefined;
  now: Date;
};

/** The demo drives of one demo Microsoft, and the handler that answers drive URLs. */
export class DemoDrives {
  private readonly drives = new Map<string, DemoDrive>();
  private readonly names = new Map([
    ...DEMO_USERS.map((user) => [user.email, user.name] as const),
    [LIBRARY_EMAIL, 'Team Library'] as const,
  ]);
  private readonly copies = new Map<string, CopyResult>();
  readonly grants = new DemoGrants();

  private driveOf(email: string, now: Date): DemoDrive {
    let drive = this.drives.get(email);
    if (!drive) {
      drive = new DemoDrive(email, now);
      this.drives.set(email, drive);
    }
    return drive;
  }

  private toJson(drive: DemoDrive, item: Item) {
    const base = {
      id: item.id,
      name: item.name,
      size: item.size,
      webUrl: webUrl(item.id, drive.email),
      lastModifiedDateTime: item.at.toISOString(),
      lastModifiedBy: { user: { displayName: this.names.get(drive.email) ?? 'Demo user' } },
      parentReference: { driveId: demoDriveId(drive.email), id: item.parent ?? undefined },
    };
    return item.folder
      ? { ...base, folder: { childCount: drive.children(item.id).length } }
      : {
          ...base,
          file: {},
          '@microsoft.graph.downloadUrl': `${DOWNLOAD_ROOT}/${item.id}?tempauth=demo`,
        };
  }

  respond = (url: string, init: RequestInit | undefined, now: Date): Response | null => {
    const headers = new Headers(init?.headers);
    if (url.startsWith(UPLOAD_HOST)) {
      return this.session(url, init, headers, now);
    }
    if (url.startsWith(MONITOR_HOST)) {
      return this.monitor(url.slice(MONITOR_HOST.length));
    }
    const isDrive =
      url.startsWith(`${GRAPH_ROOT}/me/drive`) ||
      url.startsWith(`${GRAPH_ROOT}/drives/`) ||
      url.startsWith(`${GRAPH_ROOT}/shares/`);
    if (!isDrive) {
      return null;
    }
    const bearer = headers.get('authorization')?.replace(/^Bearer /, '') ?? '';
    if (!bearer.startsWith(ACCESS_PREFIX)) {
      return new Response('Unauthorized', { status: 401 });
    }
    const viewer = this.driveOf(bearer.slice(ACCESS_PREFIX.length), now);
    return this.route(viewer, new URL(url), init, now);
  };

  private route(viewer: DemoDrive, url: URL, init: RequestInit | undefined, now: Date): Response {
    const path = decodeURIComponent(url.pathname.replace('/v1.0', ''));
    if (path === '/me/drive/root') {
      return json(this.toJson(viewer, viewer.items.get('root') as Item));
    }
    const shared = /^\/shares\/u!(.+)\/driveItem$/.exec(path);
    if (shared) {
      return this.resolveShare(shared[1] ?? '', now);
    }
    const search = /^\/me\/drive\/root\/search\(q='(.*)'\)$/.exec(path);
    if (search) {
      return this.search(viewer, search[1] ?? '');
    }
    const method = init?.method ?? 'GET';
    const found = this.lookup(viewer, path, now);
    if (found instanceof Response) {
      return found;
    }
    return this.itemRoute({ ...found, viewer: found.drive, mine: viewer, method, init, now });
  }

  /** The item a drives URL names, or the refusal: 404 for a missing item, 403 for someone else's drive. */
  private lookup(viewer: DemoDrive, path: string, now: Date) {
    const match = /^\/drives\/([^/]+)\/items\/([^/:]+)(.*)$/.exec(path);
    if (!match) {
      return missing();
    }
    const owner = (match[1] ?? '').slice(demoDriveId('').length);
    const drive = this.openable(owner, viewer, match[2] ?? '', match[3] ?? '', now);
    if (!drive) {
      return denied();
    }
    const item = drive.items.get(match[2] ?? '');
    return item ? { drive, item, rest: match[3] ?? '' } : missing();
  }

  /** The owner's drive when the viewer may open it: their own, the library, a copy source, or shared. */
  private openable(owner: string, viewer: DemoDrive, itemId: string, rest: string, now: Date) {
    if (!this.known(owner)) {
      return null;
    }
    const drive = this.driveOf(owner, now);
    const open = owner === viewer.email || owner === LIBRARY_EMAIL || rest === '/copy';
    return open || this.grants.covers(drive, itemId, viewer.email) ? drive : null;
  }

  /** The library and every demo user's drive exist; nothing else does. */
  private known(owner: string): boolean {
    return owner === LIBRARY_EMAIL || this.names.has(owner);
  }

  private monitor(key: string): Response {
    const result = this.copies.get(key);
    return result ? json(result) : missing();
  }

  /** A pasted library address: the demo library's root folder. */
  private resolveShare(encoded: string, now: Date): Response {
    const address = Buffer.from(encoded, 'base64url').toString();
    if (!address.startsWith(libraryWebUrl('').slice(0, -1))) {
      return missing();
    }
    const library = this.driveOf(LIBRARY_EMAIL, now);
    const root = this.toJson(library, library.items.get('root') as Item);
    const reference = { ...root.parentReference, siteId: 'demo-site-business-banking' };
    return json({ ...root, name: 'Business Banking Team Library', parentReference: reference });
  }

  private search(viewer: DemoDrive, raw: string): Response {
    const term = raw.replaceAll("''", "'").toLowerCase();
    const hits = [...viewer.items.values()].filter(
      (item) => item.parent !== null && item.name.toLowerCase().includes(term),
    );
    return json({ value: hits.map((item) => this.toJson(viewer, item)) });
  }

  private itemRoute(call: Call): Response {
    const { viewer, item, rest, method } = call;
    const kind = rest.startsWith(':/')
      ? ':name'
      : rest.startsWith('/permissions/')
        ? 'permissions'
        : rest;
    const handlers: Record<string, () => Response> = {
      'GET ': () => json(this.toJson(viewer, item)),
      'GET /children': () =>
        json({ value: viewer.children(item.id).map((child) => this.toJson(viewer, child)) }),
      'POST /children': () => this.makeFolder(call),
      'PUT :name': () => this.putContent(call),
      'POST :name': () => this.openSession(call),
      'POST /createLink': () => linkResponse(item, call.init),
      'POST permissions': () => json({ value: [] }),
      'POST /invite': () => this.grants.invite(call.viewer, call.item, call.init),
      'POST /copy': () => this.copy(call),
    };
    return (handlers[`${method} ${kind}`] ?? missing)();
  }

  private copy({ viewer, mine, item, init }: Call): Response {
    const body = JSON.parse(String(init?.body ?? '{}')) as {
      name?: string;
      parentReference?: { driveId?: string; id?: string };
    };
    const target = body.parentReference;
    if (target?.driveId !== demoDriveId(mine.email) || !mine.items.get(target.id ?? '')) {
      return denied();
    }
    const name = body.name ?? item.name;
    return startDemoCopy(viewer, item, mine, target.id ?? 'root', name, this.copies);
  }

  private nameIn({ viewer, item, rest }: Call): string {
    const named = /^:\/([^:]+):/.exec(rest);
    return freeName(viewer, item.id, decodeURIComponent(named?.[1] ?? 'file'));
  }

  private putContent(call: Call): Response {
    const { viewer, item, init, now } = call;
    const size = bodyBytes(init);
    return json(this.toJson(viewer, viewer.add(item.id, this.nameIn(call), false, size, now)), 201);
  }

  private openSession(call: Call): Response {
    const { viewer, item } = call;
    const key = randomUUID();
    viewer.sessions.set(key, { parent: item.id, name: this.nameIn(call), size: 0, received: 0 });
    return json({ uploadUrl: `${UPLOAD_HOST}${encodeURIComponent(viewer.email)}/${key}` });
  }

  private makeFolder({ viewer, item, init, now }: Call): Response {
    const body = JSON.parse(String(init?.body ?? '{}')) as { name?: string };
    const name = body.name ?? 'Folder';
    const taken = viewer.children(item.id).some((c) => c.name.toLowerCase() === name.toLowerCase());
    if (taken) {
      return json({ error: { code: 'nameAlreadyExists' } }, 409);
    }
    return json(this.toJson(viewer, viewer.add(item.id, name, true, 0, now)), 201);
  }

  private session(url: string, init: RequestInit | undefined, headers: Headers, now: Date) {
    const [email = '', key = ''] = url.slice(UPLOAD_HOST.length).split('/');
    const drive = this.drives.get(decodeURIComponent(email));
    const upload = drive?.sessions.get(key);
    if (!drive || !upload) {
      return missing();
    }
    if (init?.method === 'DELETE') {
      drive.sessions.delete(key);
      return new Response(null, { status: 204 });
    }
    const bytes = bodyBytes(init);
    const total = acceptedRange(headers.get('content-range'), upload.received, bytes);
    if (total === null) {
      return json({ error: { code: 'invalidRange' } }, 416);
    }
    upload.received += bytes;
    upload.size = total;
    if (upload.received < upload.size) {
      return json({ nextExpectedRanges: [`${upload.received}-`] }, 202);
    }
    drive.sessions.delete(key);
    const done = drive.add(upload.parent, upload.name, false, upload.size, now);
    return json(this.toJson(drive, done), 201);
  }
}

/** OneDrive's "rename" behaviour: a taken name gets a number. */
function freeName(drive: DemoDrive, parent: string, name: string): string {
  const taken = new Set(drive.children(parent).map((child) => child.name.toLowerCase()));
  let candidate = name;
  for (let number = 1; taken.has(candidate.toLowerCase()); number += 1) {
    candidate = name.replace(/(\.[^.]*)?$/, ` ${number}$1`);
  }
  return candidate;
}

/** The total size a Content-Range announces, when the piece starts where the last one ended. */
function acceptedRange(header: string | null, received: number, bytes: number): number | null {
  const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(header ?? '');
  if (!range || Number(range[1]) !== received || Number(range[2]) - received + 1 !== bytes) {
    return null;
  }
  return Number(range[3]);
}

function bodyBytes(init: RequestInit | undefined): number {
  return (init?.body as Uint8Array | undefined)?.byteLength ?? 0;
}
