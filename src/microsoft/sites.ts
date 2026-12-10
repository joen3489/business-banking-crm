import { FilesError } from './files.ts';
import type { FilesClient } from './files.ts';

const GRAPH = 'https://graph.microsoft.com/v1.0';
const MAX_SITES = 20;

export type Site = { id: string; name: string; webUrl: string };
export type SiteDrive = { id: string; name: string; webUrl: string };

type Raw = Record<string, unknown>;

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

function refusal(status: number): FilesError {
  if (status === 401 || status === 403 || status === 404) {
    return new FilesError('no-access', "You don't have access to search SharePoint sites");
  }
  if (status === 429 || status === 503) {
    return new FilesError('busy', 'SharePoint is busy. Try again in a minute.');
  }
  return new FilesError('failed', 'SharePoint did not complete the request.');
}

async function readList(client: FilesClient, url: string): Promise<Raw[]> {
  const response = await client.send(url, {});
  if (!response.ok) {
    throw refusal(response.status);
  }
  const body = (await response.json().catch(() => ({}))) as { value?: unknown };
  return Array.isArray(body.value) ? (body.value as Raw[]) : [];
}

/** Sites whose name matches the words typed, with the caller's own token. */
export async function searchSites(client: FilesClient, query: string): Promise<Site[]> {
  const url = `${GRAPH}/sites?search=${encodeURIComponent(query)}&$select=id,displayName,webUrl`;
  const found = await readList(client, url);
  return found
    .map((raw) => ({ id: text(raw.id), name: text(raw.displayName), webUrl: text(raw.webUrl) }))
    .filter((site) => site.id && site.name)
    .slice(0, MAX_SITES);
}

/** The document libraries (drives) of one site. */
export async function listSiteDrives(client: FilesClient, siteId: string): Promise<SiteDrive[]> {
  const url = `${GRAPH}/sites/${encodeURIComponent(siteId)}/drives?$select=id,name,webUrl`;
  const found = await readList(client, url);
  return found
    .map((raw) => ({ id: text(raw.id), name: text(raw.name), webUrl: text(raw.webUrl) }))
    .filter((drive) => drive.id && drive.name);
}

/** The display name of one site. */
export async function siteName(client: FilesClient, siteId: string): Promise<string> {
  const url = `${GRAPH}/sites/${encodeURIComponent(siteId)}?$select=displayName`;
  const response = await client.send(url, {});
  if (!response.ok) {
    throw refusal(response.status);
  }
  const body = (await response.json().catch(() => ({}))) as Raw;
  return text(body.displayName);
}
