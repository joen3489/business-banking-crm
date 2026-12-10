import type { Fetcher } from '../auth/jwks.ts';
import { KEPT_HEADERS } from '../sequences/inbound.ts';

export const GRAPH_ROOT = 'https://graph.microsoft.com/v1.0';
export const FOLDERS = ['inbox', 'sentitems'] as const;
export type Folder = (typeof FOLDERS)[number];

const WINDOW_DAYS = 30;
const MAX_BODY_CHARS = 100_000;
const MAX_SUBJECT_CHARS = 1000;
const MAX_HEADER_CHARS = 2000;
const DEFAULT_RETRY_SECONDS = 60;
const SELECT =
  'id,internetMessageId,conversationId,subject,from,toRecipients,ccRecipients,sentDateTime,receivedDateTime,body,categories,isDraft,internetMessageHeaders';
const PREFER = 'outlook.body-content-type="text", IdType="ImmutableId", odata.maxpagesize=50';
const REQUEST_TIMEOUT_MS = 30_000;

/** Microsoft asked us to wait: 429 or 503. */
export class GraphThrottledError extends Error {
  readonly retryAfterSeconds: number;

  constructor(retryAfterSeconds: number) {
    super('Microsoft asked us to slow down');
    this.name = 'GraphThrottledError';
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** The saved delta link is no longer valid (410 or `SyncStateNotFound`). */
export class GraphGoneError extends Error {
  constructor() {
    super('The saved Outlook sync position expired');
    this.name = 'GraphGoneError';
  }
}

export class GraphHttpError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`Microsoft Graph answered ${status}`);
    this.name = 'GraphHttpError';
    this.status = status;
  }
}

/** A Graph access token that can be renewed once when Graph answers 401. */
export type GraphAuth = {
  fetch: Fetcher;
  accessToken: string;
  renew: () => Promise<string>;
};

export type Person = { address: string; name: string | null };

export type GraphMessage = {
  graphId: string;
  internetMessageId: string | null;
  conversationId: string | null;
  subject: string;
  from: Person | null;
  to: Person[];
  cc: Person[];
  sentAt: string;
  receivedAt: string;
  body: string;
  categories: string[];
  isDraft: boolean;
  isInvitation: boolean;
  /** The few headers kept (lowercase names), when Graph returned them. */
  headers: Record<string, string>;
};

export type DeltaPage = {
  messages: GraphMessage[];
  deltaLink: string | null;
  /** Where to continue if this run stops before the final page. */
  nextLink: string | null;
};

/** The first request for a folder: everything received in the last 30 days. */
export function firstDeltaUrl(folder: Folder, now: Date): string {
  const since = new Date(now.getTime() - WINDOW_DAYS * 86_400_000)
    .toISOString()
    .replace(/\.\d{3}Z$/, 'Z');
  const filter = encodeURIComponent(`receivedDateTime ge ${since}`);
  return `${GRAPH_ROOT}/me/mailFolders/${folder}/messages/delta?$select=${SELECT}&$filter=${filter}`;
}

function retryAfterSeconds(response: Response): number {
  const header = response.headers.get('retry-after');
  const seconds = Number(header);
  if (header && Number.isFinite(seconds) && seconds >= 0) {
    return Math.ceil(seconds);
  }
  const date = header ? Date.parse(header) : Number.NaN;
  return Number.isNaN(date)
    ? DEFAULT_RETRY_SECONDS
    : Math.max(0, Math.ceil((date - Date.now()) / 1000));
}

async function isSyncStateGone(response: Response): Promise<boolean> {
  const body = (await response.json().catch(() => null)) as {
    error?: { code?: unknown };
  } | null;
  return body?.error?.code === 'SyncStateNotFound' || response.status === 410;
}

function requestOnce(auth: GraphAuth, url: string, prefer: string): Promise<Response> {
  return auth.fetch(url, {
    headers: { Authorization: `Bearer ${auth.accessToken}`, Prefer: prefer },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
}

export async function getJson(
  auth: GraphAuth,
  url: string,
  prefer = PREFER,
): Promise<Record<string, unknown>> {
  if (!url.startsWith(`${GRAPH_ROOT}/`)) {
    throw new GraphHttpError(400);
  }
  let response = await requestOnce(auth, url, prefer);
  if (response.status === 401) {
    auth.accessToken = await auth.renew();
    response = await requestOnce(auth, url, prefer);
  }
  if (response.status === 429 || response.status === 503) {
    throw new GraphThrottledError(retryAfterSeconds(response));
  }
  if (!response.ok) {
    if (await isSyncStateGone(response)) {
      throw new GraphGoneError();
    }
    throw new GraphHttpError(response.status);
  }
  return (await response.json()) as Record<string, unknown>;
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function personOf(value: unknown): Person | null {
  const entry = (value as { emailAddress?: { address?: unknown; name?: unknown } } | null)
    ?.emailAddress;
  const address = textOf(entry?.address).trim().toLowerCase();
  return address ? { address, name: textOf(entry?.name).trim() || null } : null;
}

function peopleOf(value: unknown): Person[] {
  const list = Array.isArray(value) ? value : [];
  return list.flatMap((entry) => personOf(entry) ?? []);
}

/** Only the headers the bounce and automatic-reply checks read. */
function keptHeaders(item: Record<string, unknown>): Record<string, string> {
  const list = Array.isArray(item.internetMessageHeaders) ? item.internetMessageHeaders : [];
  const kept: Record<string, string> = {};
  for (const entry of list as { name?: unknown; value?: unknown }[]) {
    const name = textOf(entry?.name).toLowerCase();
    if ((KEPT_HEADERS as readonly string[]).includes(name)) {
      kept[name] = textOf(entry.value).slice(0, MAX_HEADER_CHARS);
    }
  }
  return kept;
}

function isInvitation(item: Record<string, unknown>): boolean {
  const type = textOf(item['@odata.type']);
  const meeting = textOf(item.meetingMessageType);
  return type.startsWith('#microsoft.graph.eventMessage') || (meeting !== '' && meeting !== 'none');
}

/** A message as Graph returned it; null for removed items, which never delete stored mail. */
export function parseMessage(item: Record<string, unknown>): GraphMessage | null {
  if (item['@removed'] || !textOf(item.id)) {
    return null;
  }
  const received = textOf(item.receivedDateTime);
  const body = (item.body as { content?: unknown } | null)?.content;
  return {
    graphId: textOf(item.id),
    internetMessageId: textOf(item.internetMessageId) || null,
    conversationId: textOf(item.conversationId) || null,
    subject: textOf(item.subject).slice(0, MAX_SUBJECT_CHARS),
    from: personOf(item.from),
    to: peopleOf(item.toRecipients),
    cc: peopleOf(item.ccRecipients),
    sentAt: textOf(item.sentDateTime) || received,
    receivedAt: received || textOf(item.sentDateTime),
    body: textOf(body).slice(0, MAX_BODY_CHARS),
    categories: Array.isArray(item.categories) ? item.categories.map(textOf) : [],
    isDraft: item.isDraft === true,
    isInvitation: isInvitation(item),
    headers: keptHeaders(item),
  };
}

function parsePage(body: Record<string, unknown>): DeltaPage {
  const items = Array.isArray(body.value) ? (body.value as Record<string, unknown>[]) : [];
  const delta = body['@odata.deltaLink'];
  return {
    messages: items.flatMap((item) => parseMessage(item) ?? []),
    deltaLink: typeof delta === 'string' ? delta : null,
    nextLink: typeof body['@odata.nextLink'] === 'string' ? body['@odata.nextLink'] : null,
  };
}

/**
 * Reads a delta query page by page, following next links. `onPage` stores each page; the page
 * that carries the delta link is the last one, so the caller saves the link with that page.
 */
export async function readDelta(
  auth: GraphAuth,
  startUrl: string,
  onPage: (page: DeltaPage) => void,
): Promise<void> {
  let url: string | null = startUrl;
  while (url) {
    const body = await getJson(auth, url);
    const page = parsePage(body);
    onPage(page);
    if (!page.nextLink && !page.deltaLink) {
      throw new GraphHttpError(502);
    }
    url = page.nextLink;
  }
}
