import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { configuredToday } from '../../dates.ts';
import { applyCustomFilters } from '../../domain/custom-filters.ts';
import { usedUnits } from '../../commands/enrichment-start.ts';
import { currentEnrichment } from '../../enrichment/config.ts';
import { RUN_MAX_COMPANIES, estimateRun } from '../../enrichment/estimate.ts';
import { monthOf } from '../../enrichment/query.ts';
import { PROVIDER_IDS, PROVIDER_LABELS } from '../../enrichment/types.ts';
import type { ProviderId } from '../../enrichment/types.ts';
import { AppError } from '../../errors.ts';
import { whenTag } from './when.ts';
import { sightOf } from '../../auth/sight.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath } from '../paths.ts';
import { listCompanies, readFilters } from './directory-data.ts';
import { isManager } from './directory-widgets.ts';
import { breadcrumb } from './record-layout.ts';
import { card, pageHeader, pill } from './layout-widgets.ts';
import { entryFilters, listEntries } from './prospect-data.ts';
import { viewableList } from './prospect-list.ts';
import { postForm, table } from './widgets.ts';

export const runPath = (id: string) => `/enrichment/runs/${encodeURIComponent(id)}`;

/** The "Look up these companies" button on a list page; managers and admins only. */
export function bulkLookupLink(actor: Actor, query: string): SafeHtml {
  return isManager(actor)
    ? html`<a class="button small" href="/enrichment/bulk?${query}">Look up these companies</a>`
    : html``;
}

type Chosen = { title: string; ids: string[]; names: Map<string, string>; total: number };

function companiesFromFilters(db: DatabaseSync, actor: Actor, url: URL): Chosen {
  const filters = { ...readFilters(url), archived: false };
  const found = applyCustomFilters(
    db,
    'company',
    url.searchParams,
    listCompanies(db, actor, filters),
  );
  const names = new Map(found.map((company) => [company.id, company.legal_name]));
  return { title: 'Companies in this view', ids: [...names.keys()], names, total: names.size };
}

function companiesFromList(db: DatabaseSync, actor: Actor, url: URL): Chosen {
  const list = viewableList(db, actor, url.searchParams.get('list') ?? '');
  const entries = listEntries(
    db,
    list.id,
    entryFilters(url.searchParams),
    configuredToday(),
    sightOf(db, actor),
  );
  const lookup = db.prepare(
    'SELECT legal_name FROM companies WHERE id = ? AND archived_at IS NULL',
  );
  const names = new Map<string, string>();
  for (const entry of entries) {
    const row = entry.deal_company_id
      ? (lookup.get(entry.deal_company_id) as { legal_name: string } | undefined)
      : undefined;
    if (row && entry.deal_company_id) {
      names.set(entry.deal_company_id, row.legal_name);
    }
  }
  return { title: `Companies on ${list.name}`, ids: [...names.keys()], names, total: names.size };
}

function chosenFrom(db: DatabaseSync, actor: Actor, url: URL): Chosen {
  const source = url.searchParams.get('source');
  if (source === 'list') {
    return companiesFromList(db, actor, url);
  }
  if (source === 'companies') {
    return companiesFromFilters(db, actor, url);
  }
  throw new AppError(404, 'Not found');
}

function unitsLeft(db: DatabaseSync, id: ProviderId): number | null {
  const info = currentEnrichment()?.providers[id].info;
  if (!info?.enabled || info.monthlyCap === 0) {
    return null;
  }
  return Math.max(0, info.monthlyCap - usedUnits(db, id, monthOf(configuredToday())));
}

function estimateRows(db: DatabaseSync, ids: string[]): SafeHtml[] {
  const company = estimateRun(db, ids, { providers: [...PROVIDER_IDS], people: false });
  const people = estimateRun(db, ids, { providers: [], people: true });
  return PROVIDER_IDS.filter((id) => currentEnrichment()?.providers[id].info.enabled).map((id) => {
    const left = unitsLeft(db, id);
    const peopleText = id === 'apollo' ? `${people.apollo} (people, at most)` : '';
    return html`<tr>
      <td>${PROVIDER_LABELS[id]}</td>
      <td>${company[id]}</td>
      <td>${peopleText}</td>
      <td>${left === null ? 'no monthly limit' : `${left} left this month`}</td>
    </tr>`;
  });
}

function runForm(db: DatabaseSync, chosen: Chosen): SafeHtml {
  const runtime = currentEnrichment();
  const on = PROVIDER_IDS.filter((id) => runtime?.providers[id].info.enabled);
  if (on.length === 0) {
    return html`<p class="muted">No enrichment provider is turned on.</p>`;
  }
  const ids = chosen.ids.slice(0, RUN_MAX_COMPANIES);
  const boxes = on.map(
    (id) =>
      html`<label
        ><input type="checkbox" name="provider" value="${id}" ${id === 'apollo' ? 'checked' : ''} />
        ${PROVIDER_LABELS[id]}</label
      >`,
  );
  const people = runtime?.providers.apollo.client?.people
    ? html`<label
        ><input type="checkbox" name="people" value="1" /> People (Apollo): contacts are created for
        the decision-makers Apollo finds</label
      >`
    : html``;
  const hidden = ids.map((id) => html`<input type="hidden" name="companyId" value="${id}" />`);
  return postForm('/enrichment/runs', 'Start the lookups', [...boxes, people, ...hidden]);
}

/**
 * Look up these companies: the companies of a prospect list or of the filtered company list (at
 * most 50), the providers to ask, and the units the run would use against what is left this month.
 * The command refuses a run that would pass a cap. Managers and admins only.
 */
export function bulkPage(db: DatabaseSync, actor: Actor, url: URL): SafeHtml {
  const chosen = chosenFrom(db, actor, url);
  const ids = chosen.ids.slice(0, RUN_MAX_COMPANIES);
  const more =
    chosen.total > RUN_MAX_COMPANIES
      ? html`<p class="field-warning">
          This view has ${chosen.total} companies. A run takes the first ${RUN_MAX_COMPANIES};
          narrow the filter to choose others.
        </p>`
      : '';
  const rows = ids.map(
    (id) =>
      html`<tr>
        <td><a href="${companyPath(id)}">${chosen.names.get(id)}</a></td>
      </tr>`,
  );
  return layout(
    'Look up these companies',
    html`${breadcrumb('Companies', '/companies', 'Look up these companies')}
    ${pageHeader('Look up these companies', chosen.title)}
    ${card(
      'Units this run would use',
      html`${table(['Provider', 'Companies', 'People', 'Left'], estimateRows(db, ids), 'No provider is turned on.')}
        <p class="muted">
          Only each company's name, website domain, city, state and NAICS code are sent, and for
          people only Apollo's organization id and person ids. The calls run one after another in
          the background. A run that would pass a monthly limit is refused.
        </p>`,
    )}
    ${card(`${ids.length} ${ids.length === 1 ? 'company' : 'companies'}`, html`${more}${table(['Company'], rows, 'There are no companies to look up.')}`)}
    ${ids.length > 0 ? card('Start', runForm(db, chosen)) : ''}`,
  );
}

type RunRow = {
  id: string;
  started_by: string;
  started_at: string;
  finished_at: string | null;
  status: string;
  providers: string;
  people: number;
  company_ids: string;
  message: string;
  starter: string | null;
};

type LookupLine = {
  company_id: string;
  provider: ProviderId;
  people: number;
  outcome: string;
  message: string;
  units: number;
};

function lineText(line: LookupLine): string {
  const label = `${PROVIDER_LABELS[line.provider]}${line.people ? ' people' : ''}`;
  const text = line.outcome === 'pending' ? 'working' : line.message || line.outcome;
  return `${label}: ${text}`;
}

function companyRow(db: DatabaseSync, companyId: string, lines: LookupLine[]) {
  const company = db.prepare('SELECT legal_name FROM companies WHERE id = ?').get(companyId) as
    { legal_name: string } | undefined;
  const mine = lines.filter((line) => line.company_id === companyId);
  const done = mine.length > 0 && mine.every((line) => line.outcome !== 'pending');
  const state = done ? 'Done' : mine.length > 0 ? 'Working' : 'Waiting';
  const detail = mine.map((line) => html`<div>${lineText(line)}</div>`);
  return html`<tr>
    <td><a href="${companyPath(companyId)}">${company?.legal_name ?? 'Company'}</a></td>
    <td>${state}</td>
    <td>${detail}</td>
    <td>${mine.reduce((sum, line) => sum + line.units, 0)}</td>
  </tr>`;
}

/** A bulk run's status: how far it is, how each company went, the units used. No vendor text. */
export function runPage(db: DatabaseSync, id: string): SafeHtml {
  const run = db
    .prepare(
      `SELECT r.*, u.display_name AS starter FROM enrichment_runs r
       LEFT JOIN users u ON u.id = r.started_by WHERE r.id = ?`,
    )
    .get(id) as RunRow | undefined;
  if (!run) {
    throw new AppError(404, 'Run not found');
  }
  const companyIds = JSON.parse(run.company_ids) as string[];
  const lines = db
    .prepare(
      `SELECT company_id, provider, people, outcome, message, units FROM enrichment_lookups
       WHERE run_id = ? ORDER BY started_at, rowid`,
    )
    .all(id) as LookupLine[];
  const reached = new Set(
    lines.filter((line) => line.outcome !== 'pending').map((l) => l.company_id),
  );
  const done = companyIds.filter((company) => reached.has(company)).length;
  const tone = run.status === 'running' ? 'warn' : run.status === 'finished' ? 'good' : 'bad';
  const rows = companyIds.map((company) => companyRow(db, company, lines));
  const used = lines.reduce((sum, line) => sum + line.units, 0);
  return layout(
    'Lookup run',
    html`${breadcrumb('Companies', '/companies', 'Lookup run')}
    ${pageHeader('Lookup run', `Started by ${run.starter ?? run.started_by}, ${whenTag(run.started_at)}`, [html`<a class="button small" href="${runPath(run.id)}">Refresh</a>`], pill(run.status, tone))}
    ${card(
      'Progress',
      html`<p>${done} of ${companyIds.length} companies done. ${used} units used.</p>
        <p class="muted">${run.message}</p>`,
    )}
    ${card('Companies', table(['Company', 'State', 'Lookups', 'Units'], rows, 'No companies.', [3]))}`,
  );
}
