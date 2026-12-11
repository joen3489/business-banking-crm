import { isLocalOrigin } from '../auth/actor.ts';

/** A version both Tableau Server 2023.1 or later and Tableau Cloud accept. */
export const DEFAULT_API_VERSION = '3.19';
const TIMEOUT_MS = 30_000;
const MAX_BYTES = 50 * 1024 * 1024;
const LIST_LIMIT = 1000;
const MAX_LIST_PAGES = 20;
const SLOW_SENTENCE = 'Tableau did not answer within 30 seconds.';
const REDIRECT_SENTENCE =
  'Tableau answered with a redirect, which the CRM does not follow. Check CRM_TABLEAU_URL.';
const BODY_SENTENCE = 'The CRM lost the connection to Tableau while reading its answer.';
const UNKNOWN_FORM_SENTENCE = 'Tableau answered in a form the CRM does not know.';

export type TableauConfig = {
  baseUrl: string;
  /** The site's content URL; empty for the default site on Tableau Server. */
  site: string;
  tokenName: string;
  tokenSecret: string;
  apiVersion: string;
  /** Tests shorten these; the defaults are 30 seconds and 50 MB. */
  timeoutMs?: number;
  maxBytes?: number;
};

export type TableauView = {
  id: string;
  name: string;
  /** "Workbook/sheets/View", as the REST API names it. */
  contentUrl: string;
  workbookName: string;
};

/** A failure told as one plain sentence for the feed page. It never carries the token or a response body. */
export class TableauError extends Error {}

/**
 * The scheme, host and port of the configured address, and nothing else: no path, query or
 * credentials travel with it into logs, pages or requests. The address is never put in an error.
 */
function originOf(address: string): string {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    throw new Error('CRM_TABLEAU_URL is not a web address');
  }
  if (url.username || url.password) {
    throw new Error('CRM_TABLEAU_URL must not carry a username or password');
  }
  if (url.protocol !== 'https:' && !isLocalOrigin(url.origin)) {
    throw new Error('CRM_TABLEAU_URL must be https unless it is localhost');
  }
  return url.origin;
}

/** What pages and the log may say of the address: scheme, host and port. */
export function tableauOrigin(config: Pick<TableauConfig, 'baseUrl'>): string {
  return new URL(config.baseUrl).origin;
}

export function loadTableauConfig(env: Record<string, string | undefined>): TableauConfig | null {
  if (env.CRM_TABLEAU !== '1') {
    return null;
  }
  const text = (name: string) => env[name]?.trim() ?? '';
  const given = text('CRM_TABLEAU_URL');
  if (!given || !text('CRM_TABLEAU_TOKEN_NAME') || !text('CRM_TABLEAU_TOKEN_SECRET')) {
    throw new Error(
      'CRM_TABLEAU=1 requires CRM_TABLEAU_URL, CRM_TABLEAU_TOKEN_NAME and CRM_TABLEAU_TOKEN_SECRET',
    );
  }
  return {
    baseUrl: originOf(given),
    site: text('CRM_TABLEAU_SITE'),
    tokenName: text('CRM_TABLEAU_TOKEN_NAME'),
    tokenSecret: text('CRM_TABLEAU_TOKEN_SECRET'),
    apiVersion: text('CRM_TABLEAU_API_VERSION') || DEFAULT_API_VERSION,
  };
}

export type ViewFilter = { field: string; value: string };

export type TableauClient = {
  listViews: (search: string) => Promise<TableauView[]>;
  viewCsv: (viewId: string, filters: ViewFilter[]) => Promise<string>;
  signOut: () => Promise<void>;
};

type Session = { token: string; siteId: string };
type Json = Record<string, unknown>;

const STATUS_SENTENCES: Record<number, string> = {
  401: 'Tableau refused the sign-in. Check the token name and secret.',
  403: 'The Tableau service account may not read that.',
  404: 'Tableau does not have that view. It may have been moved or deleted.',
  429: 'Tableau is asking us to slow down. Try again in a few minutes.',
};

function failureSentence(status: number): string {
  return (
    STATUS_SENTENCES[status] ??
    (status >= 500
      ? 'Tableau had an internal problem. Try again later.'
      : `Tableau answered with status ${status}.`)
  );
}

const TOO_LARGE = 'The report is larger than 50 MB. Filter the view in Tableau.';

async function readChunks(response: Response, limit: number): Promise<Uint8Array[]> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body?.getReader();
  for (let part = await reader?.read(); part && !part.done; part = await reader?.read()) {
    size += part.value.byteLength;
    if (size > limit) {
      await reader?.cancel();
      throw new TableauError(TOO_LARGE);
    }
    chunks.push(part.value);
  }
  return chunks;
}

/** Reads a body up to the size cap; a larger one is refused rather than held in memory. */
async function readCapped(response: Response, limit: number): Promise<string> {
  if (Number(response.headers.get('content-length') ?? 0) > limit) {
    throw new TableauError(TOO_LARGE);
  }
  try {
    return Buffer.concat(await readChunks(response, limit)).toString('utf8');
  } catch (error) {
    throw error instanceof TableauError ? error : new TableauError(bodySentence(error));
  }
}

/** A timeout or abort while the body streams in reads as the same sentence as one before it. */
function bodySentence(error: unknown): string {
  const name = error instanceof Error ? error.name : '';
  return name === 'TimeoutError' || name === 'AbortError' ? SLOW_SENTENCE : BODY_SENTENCE;
}

/** Parses an answer; a malformed one is a fixed sentence, never the parser's message (it can quote the text). */
function parseJson(text: string): Json {
  try {
    return asRecord(JSON.parse(text));
  } catch {
    throw new TableauError(UNKNOWN_FORM_SENTENCE);
  }
}

function sendSentence(error: unknown): string {
  if (error instanceof Error && error.name === 'TimeoutError') {
    return SLOW_SENTENCE;
  }
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause.message : '';
  return /redirect/i.test(cause)
    ? REDIRECT_SENTENCE
    : 'The CRM could not reach Tableau. Check the address and the network path.';
}

function asRecord(value: unknown): Json {
  return value !== null && typeof value === 'object' ? (value as Json) : {};
}

/** One signed-in conversation with Tableau's REST API: personal access token in, token out. */
class Rest {
  private session: Session | null = null;
  private readonly config: TableauConfig;
  private readonly fetcher: typeof fetch;

  constructor(config: TableauConfig, fetcher: typeof fetch) {
    this.config = config;
    this.fetcher = fetcher;
  }

  private limit(): number {
    return this.config.maxBytes ?? MAX_BYTES;
  }

  private api(path: string): string {
    return `${this.config.baseUrl}/api/${this.config.apiVersion}${path}`;
  }

  /** One request. A redirect is refused: following it would hand the token to another address. */
  private async send(url: string, init: RequestInit): Promise<Response> {
    let response: Response;
    try {
      response = await this.fetcher(url, {
        ...init,
        redirect: 'error',
        signal: AbortSignal.timeout(this.config.timeoutMs ?? TIMEOUT_MS),
      });
    } catch (error) {
      throw new TableauError(sendSentence(error));
    }
    if (response.status >= 300 && response.status < 400) {
      throw new TableauError(REDIRECT_SENTENCE);
    }
    return response;
  }

  private async signIn(): Promise<Session> {
    const { tokenName, tokenSecret, site } = this.config;
    const credentials = {
      personalAccessTokenName: tokenName,
      personalAccessTokenSecret: tokenSecret,
      site: { contentUrl: site },
    };
    const response = await this.send(this.api('/auth/signin'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ credentials }),
    });
    if (!response.ok) {
      throw new TableauError(failureSentence(response.status));
    }
    const answer = asRecord(parseJson(await readCapped(response, this.limit())).credentials);
    const token = String(answer.token ?? '');
    const siteId = String(asRecord(answer.site).id ?? '');
    if (!token || !siteId) {
      throw new TableauError('Tableau answered the sign-in in a form the CRM does not know.');
    }
    return { token, siteId };
  }

  /** One authorised GET; a 401 signs in again once, since a token can expire between calls. */
  async get(path: (siteId: string) => string, accept: string): Promise<string> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      this.session ??= await this.signIn();
      const headers = { 'X-Tableau-Auth': this.session.token, Accept: accept };
      const response = await this.send(this.api(path(this.session.siteId)), { headers });
      if (response.status === 401 && attempt === 0) {
        this.session = null;
      } else if (!response.ok) {
        throw new TableauError(failureSentence(response.status));
      } else {
        return readCapped(response, this.limit());
      }
    }
    throw new TableauError(failureSentence(401));
  }

  /** Every view or workbook, a page of 1000 at a time, up to a cap of 20 pages. */
  async list(path: 'views' | 'workbooks'): Promise<Json[]> {
    const found: Json[] = [];
    for (let page = 1; page <= MAX_LIST_PAGES; page += 1) {
      const url = (siteId: string) =>
        `/sites/${siteId}/${path}?pageSize=${LIST_LIMIT}&pageNumber=${page}`;
      const inner = asRecord(parseJson(await this.get(url, 'application/json'))[path]);
      const items = inner[path === 'views' ? 'view' : 'workbook'];
      const onPage = Array.isArray(items) ? items.map(asRecord) : [];
      found.push(...onPage);
      if (onPage.length < LIST_LIMIT) {
        break;
      }
    }
    return found;
  }

  async signOut(): Promise<void> {
    const current = this.session;
    this.session = null;
    if (current) {
      const headers = { 'X-Tableau-Auth': current.token };
      await this.send(this.api('/auth/signout'), { method: 'POST', headers }).catch(
        () => undefined,
      );
    }
  }
}

/** A Tableau REST client for Server or Cloud: sign in with a personal access token, read, sign out. */
export function createTableauClient(
  config: TableauConfig,
  fetcher: typeof fetch = fetch,
): TableauClient {
  const rest = new Rest(config, fetcher);
  return {
    async listViews(search) {
      const [views, workbooks] = await Promise.all([rest.list('views'), rest.list('workbooks')]);
      const names = new Map(workbooks.map((item) => [String(item.id), String(item.name)]));
      const needle = search.trim().toLowerCase();
      return views
        .map((item) => ({
          id: String(item.id),
          name: String(item.name),
          contentUrl: String(item.contentUrl ?? ''),
          workbookName: names.get(String(asRecord(item.workbook).id)) ?? '',
        }))
        .filter((view) => `${view.name} ${view.workbookName}`.toLowerCase().includes(needle));
    },
    viewCsv(viewId, filters) {
      const query = new URLSearchParams(filters.map((item) => [`vf_${item.field}`, item.value]));
      const suffix = query.size > 0 ? `?${query.toString()}` : '';
      const path = (siteId: string) =>
        `/sites/${siteId}/views/${encodeURIComponent(viewId)}/data${suffix}`;
      return rest.get(path, 'text/csv');
    },
    signOut: () => rest.signOut(),
  };
}
