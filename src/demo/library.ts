/**
 * The demo's shared SharePoint library, sharing links and folder copies. The library is one more
 * in-memory drive that every signed-in demo user may read and write, standing in for SharePoint
 * permissions. Names and sizes only, never contents.
 */
import { randomUUID } from 'node:crypto';
import type { DemoDrive, Item } from './drive.ts';

export const LIBRARY_EMAIL = 'team-library';
export const LIBRARY_WEB_ROOT = 'https://sharepoint.demo.test/sites/business-banking/Documents';
export const MONITOR_HOST = 'https://monitor.demo.test/copy/';
const SHARE_ROOT = 'https://sharepoint.demo.test/share';

type LibraryFile = readonly [name: string, size: number];

const LIBRARY_FILES: Record<string, readonly LibraryFile[]> = {
  Marketing: [
    ['Business banking one-pager.pdf', 184_300],
    ['Brand guidelines.pdf', 2_480_000],
    ['Current rate sheet.xlsx', 41_200],
  ],
  Collateral: [
    ['Equipment loan term sheet.docx', 36_900],
    ['Line of credit overview.pdf', 312_000],
    ['Commercial real estate checklist.docx', 28_400],
  ],
};

/** Fills the library drive: a welcome file and the Marketing and Collateral folders. */
export function seedLibrary(drive: DemoDrive, now: Date): void {
  drive.add('root', 'Welcome to the team library.docx', false, 18_200, now);
  for (const [folder, files] of Object.entries(LIBRARY_FILES)) {
    const made = drive.add('root', folder, true, 0, now);
    for (const [name, size] of files) {
      drive.add(made.id, name, false, size, now);
    }
  }
}

/** The address of a SharePoint file or folder, for the library drive. */
export const libraryWebUrl = (id: string) => `${LIBRARY_WEB_ROOT}/${id}`;

/** What the demo answers to "make a link": organization or named people, never anonymous. */
export function linkResponse(item: Item, init: RequestInit | undefined): Response {
  const body = JSON.parse(String(init?.body ?? '{}')) as { scope?: string };
  if (body.scope !== 'organization' && body.scope !== 'users') {
    return Response.json({ error: { code: 'invalidRequest' } }, { status: 400 });
  }
  const link = {
    type: 'view',
    scope: body.scope,
    webUrl: `${SHARE_ROOT}/${item.id}-${body.scope}`,
  };
  return Response.json({ id: `permission-${item.id}`, link });
}

export type CopyResult = { status: 'completed' | 'failed'; resourceId?: string };

/** Copies an item and everything under it; returns the new top item's id. */
function copyTree(from: DemoDrive, item: Item, to: DemoDrive, parent: string, name: string) {
  const made = to.add(parent, name, item.folder, item.size, item.at);
  for (const child of from.children(item.id)) {
    copyTree(from, child, to, made.id, child.name);
  }
  return made.id;
}

/** Copies into the viewer's drive at once and remembers how it ended, for the monitor to report. */
export function startDemoCopy(
  from: DemoDrive,
  item: Item,
  to: DemoDrive,
  parent: string,
  name: string,
  results: Map<string, CopyResult>,
): Response {
  const key = randomUUID();
  const taken = to
    .children(parent)
    .some((child) => child.name.toLowerCase() === name.toLowerCase());
  results.set(
    key,
    taken
      ? { status: 'failed' }
      : { status: 'completed', resourceId: copyTree(from, item, to, parent, name) },
  );
  return new Response(null, { status: 202, headers: { Location: `${MONITOR_HOST}${key}` } });
}

export class DemoGrants {
  private readonly grants = new Map<string, Set<string>>();
  readonly invites: { itemId: string; emails: string[]; roles: string[]; send: boolean }[] = [];

  /** Records who a folder was shared with, so the invited person can open it. */
  invite(drive: DemoDrive, item: Item, init: RequestInit | undefined): Response {
    const body = JSON.parse(String(init?.body ?? '{}')) as {
      recipients?: { email?: string }[];
      roles?: string[];
      sendInvitation?: boolean;
    };
    const emails = (body.recipients ?? []).map((entry) => (entry.email ?? '').toLowerCase());
    const roles = body.roles ?? [];
    const key = `${drive.email}:${item.id}`;
    const people = this.grants.get(key) ?? new Set<string>();
    emails.forEach((email) => people.add(email));
    this.grants.set(key, people);
    this.invites.push({ itemId: item.id, emails, roles, send: body.sendInvitation === true });
    return Response.json({ value: emails.map((email) => ({ id: `grant-${email}`, roles })) });
  }

  /** True when the item, or a folder above it, was shared with this person. */
  covers(drive: DemoDrive, itemId: string, email: string): boolean {
    const chain = [];
    for (let at = drive.items.get(itemId); at; at = drive.items.get(at.parent ?? '')) {
      chain.push(at.id);
    }
    return chain.some((id) => this.grants.get(`${drive.email}:${id}`)?.has(email));
  }
}

const SITES = 'https://graph.microsoft.com/v1.0/sites';
const SITE_LIST = [
  {
    id: 'demo-site-business-banking',
    displayName: 'Business Banking',
    webUrl: 'https://sharepoint.demo.test/sites/business-banking',
  },
  {
    id: 'demo-site-intranet',
    displayName: 'Credit Union Intranet',
    webUrl: 'https://sharepoint.demo.test/sites/intranet',
  },
];

/** The demo's SharePoint sites: search by name, one site, a site's libraries (only Business Banking has one). */
export function demoSitesResponse(url: string): Response | null {
  if (!url.startsWith(SITES)) {
    return null;
  }
  const parsed = new URL(url);
  const path = decodeURIComponent(parsed.pathname.replace('/v1.0', ''));
  const drives = /^\/sites\/([^/]+)\/drives$/.exec(path);
  if (drives) {
    const own = drives[1] === SITE_LIST[0]?.id;
    const value = own
      ? [{ id: `demo-drive-${LIBRARY_EMAIL}`, name: 'Documents', webUrl: LIBRARY_WEB_ROOT }]
      : [];
    return Response.json({ value });
  }
  const single = /^\/sites\/([^/]+)$/.exec(path);
  if (single) {
    const found = SITE_LIST.find((site) => site.id === single[1]);
    return found ? Response.json(found) : Response.json({}, { status: 404 });
  }
  const term = (parsed.searchParams.get('search') ?? '').toLowerCase();
  return Response.json({
    value: SITE_LIST.filter((site) => site.displayName.toLowerCase().includes(term)),
  });
}
