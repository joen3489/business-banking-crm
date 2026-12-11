/**
 * The demo Tableau: one `fetch` that stands in for Tableau's REST API, with no network. It knows
 * the sign-in, the lists of workbooks and views, and a view's data as CSV with `vf_` filters.
 */
import { configuredToday } from '../dates.ts';
import type { TableauConfig } from '../tableau/client.ts';
import { DEMO_TABLEAU_TOKEN, DEMO_TABLEAU_URL, DEMO_VIEWS, demoTable } from './tableau-data.ts';

const SITE_ID = 'demo-site-0000';
const SESSION_TOKEN = 'demo-tableau-session';

export const DEMO_TABLEAU_CONFIG: TableauConfig = {
  baseUrl: DEMO_TABLEAU_URL,
  site: '',
  tokenName: DEMO_TABLEAU_TOKEN.name,
  tokenSecret: DEMO_TABLEAU_TOKEN.secret,
  apiVersion: '3.19',
};

function csvCell(value: string): string {
  return /[",\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

/** The rows whose column equals each `vf_<column>` value in the query. */
function filtered(table: string[][], query: URLSearchParams): string[][] {
  const [header = [], ...rows] = table;
  const wanted = [...query].filter(([name]) => name.startsWith('vf_'));
  const kept = rows.filter((row) =>
    wanted.every(([name, value]) => row[header.indexOf(name.slice(3))] === value),
  );
  return [header, ...kept];
}

function jsonReply(body: unknown): Response {
  return Response.json(body);
}

function signInReply(init: RequestInit | undefined): Response {
  const body = JSON.parse(String(init?.body ?? '{}')) as {
    credentials?: { personalAccessTokenName?: string; personalAccessTokenSecret?: string };
  };
  const given = body.credentials;
  const ok =
    given?.personalAccessTokenName === DEMO_TABLEAU_TOKEN.name &&
    given.personalAccessTokenSecret === DEMO_TABLEAU_TOKEN.secret;
  return ok
    ? jsonReply({ credentials: { token: SESSION_TOKEN, site: { id: SITE_ID, contentUrl: '' } } })
    : new Response('', { status: 401 });
}

function listReply(kind: 'views' | 'workbooks'): Response {
  if (kind === 'workbooks') {
    const names = [...new Set(DEMO_VIEWS.map((view) => view.workbook))];
    const items = names.map((name) => ({ id: `wb-${name}`, name }));
    return jsonReply({ workbooks: { workbook: items } });
  }
  const items = DEMO_VIEWS.map((view) => ({
    id: view.id,
    name: view.name,
    contentUrl: view.path.replace('/', '/sheets/'),
    workbook: { id: `wb-${view.workbook}` },
  }));
  return jsonReply({ views: { view: items } });
}

function dataReply(viewId: string, query: URLSearchParams): Response {
  const table = demoTable(viewId, configuredToday());
  if (!table) {
    return new Response('', { status: 404 });
  }
  const text = filtered(table, query)
    .map((row) => row.map(csvCell).join(','))
    .join('\n');
  return new Response(text, { headers: { 'Content-Type': 'text/csv' } });
}

export type DemoTableau = { fetch: typeof fetch };

function authorised(path: string, url: URL, init?: RequestInit): Response {
  const headers = new Headers(init?.headers);
  if (headers.get('X-Tableau-Auth') !== SESSION_TOKEN) {
    return new Response('', { status: 401 });
  }
  const list = /^\/sites\/[^/]+\/(views|workbooks)$/.exec(path);
  const data = /^\/sites\/[^/]+\/views\/([^/]+)\/data$/.exec(path);
  if (path === '/auth/signout') {
    return new Response('', { status: 204 });
  }
  if (list) {
    return listReply(list[1] === 'views' ? 'views' : 'workbooks');
  }
  if (data) {
    return dataReply(decodeURIComponent(data[1] ?? ''), url.searchParams);
  }
  return new Response('', { status: 404 });
}

export function createDemoTableau(): DemoTableau {
  const respond = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    const path = url.pathname.replace(/^\/api\/[\d.]+/, '');
    if (!String(input).startsWith(DEMO_TABLEAU_URL)) {
      return Promise.resolve(new Response('', { status: 404 }));
    }
    const reply = path === '/auth/signin' ? signInReply(init) : authorised(path, url, init);
    return Promise.resolve(reply);
  };
  return { fetch: respond as typeof fetch };
}

export const demoTableau: DemoTableau = createDemoTableau();
