import type { DatabaseSync } from 'node:sqlite';
import { configuredDateOf, configuredToday } from '../../dates.ts';
import { currentEnrichment } from '../../enrichment/config.ts';
import type { ProviderInfo } from '../../enrichment/config.ts';
import { monthOf, unitsUsed } from '../../enrichment/query.ts';
import { PROVIDER_IDS, PROVIDER_LABELS } from '../../enrichment/types.ts';
import type { ProviderId } from '../../enrichment/types.ts';
import { localTimeText } from '../../domain/time-zone.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { companyPath } from '../paths.ts';
import { runPath } from './enrichment-bulk.ts';
import { card, pageHeader, pill } from './layout-widgets.ts';
import { table } from './widgets.ts';

const MAPPING_TEXT: Record<ProviderInfo['mapping'], string> = {
  ready: 'Ready',
  awaiting: "Awaiting the vendor's documentation",
  fake: 'Demo fake, nothing leaves the machine',
  'built in': 'Built in',
};

function providerRow(db: DatabaseSync, id: ProviderId, month: string): SafeHtml {
  const info = currentEnrichment()?.providers[id].info;
  if (!info) {
    return html`<tr>
      <td>${PROVIDER_LABELS[id]}</td>
      <td colspan="5">Not configured</td>
    </tr>`;
  }
  const used = unitsUsed(db, id, month);
  const cap = info.monthlyCap === 0 ? 'no limit' : String(info.monthlyCap);
  return html`<tr>
    <td>${PROVIDER_LABELS[id]}</td>
    <td>${info.enabled ? pill('On', 'good') : pill('Off')}</td>
    <td>${info.keyPresent ? 'Yes' : 'No'}</td>
    <td>${MAPPING_TEXT[info.mapping]}</td>
    <td>${used} of ${cap}</td>
    <td>${info.retainDays} days</td>
  </tr>`;
}

type LookupLine = {
  started_at: string;
  provider: ProviderId;
  company_id: string | null;
  legal_name: string | null;
  started_by: string;
  display_name: string | null;
  sent_json: string;
  people: number;
  outcome: string;
  message: string;
  units: number;
};

function sentText(json: string): string {
  const sent = JSON.parse(json) as Record<string, string>;
  return Object.entries(sent)
    .map(([name, value]) => `${name} "${value}"`)
    .join(', ');
}

function companyCell(line: LookupLine): SafeHtml | string {
  return line.company_id
    ? html`<a href="${companyPath(line.company_id)}">${line.legal_name}</a>`
    : 'Industry (no company)';
}

function lookupRow(line: LookupLine): SafeHtml {
  return html`<tr>
    <td>${localTimeText(line.started_at)}</td>
    <td>${companyCell(line)}</td>
    <td>${PROVIDER_LABELS[line.provider]}${line.people ? ' (people)' : ''}</td>
    <td>${line.display_name ?? line.started_by}</td>
    <td>${sentText(line.sent_json)}</td>
    <td>${line.message ? `${line.outcome}: ${line.message}` : line.outcome}</td>
    <td>${line.units}</td>
  </tr>`;
}

/** Apollo's units this month that went to people lookups, counted from the log. */
function peopleUsage(db: DatabaseSync, month: string): SafeHtml {
  const rows = db
    .prepare('SELECT finished_at, units FROM enrichment_lookups WHERE people = 1 AND units > 0')
    .all() as { finished_at: string; units: number }[];
  const units = rows
    .filter((row) => monthOf(configuredDateOf(row.finished_at)) === month)
    .reduce((sum, row) => sum + row.units, 0);
  return html`<p class="muted">Apollo people lookups used ${units} of this month's units.</p>`;
}

type RunLine = {
  id: string;
  started_at: string;
  status: string;
  message: string;
  starter: string | null;
};

/** The ten latest bulk runs, each linking to its status page. */
function recentRuns(db: DatabaseSync): SafeHtml {
  const runs = db
    .prepare(
      `SELECT r.id, r.started_at, r.status, r.message, u.display_name AS starter
       FROM enrichment_runs r LEFT JOIN users u ON u.id = r.started_by
       ORDER BY r.started_at DESC, r.rowid DESC LIMIT 10`,
    )
    .all() as RunLine[];
  const rows = runs.map(
    (run) =>
      html`<tr>
        <td><a href="${runPath(run.id)}">${localTimeText(run.started_at)}</a></td>
        <td>${run.starter ?? ''}</td>
        <td>${run.status}</td>
        <td>${run.message}</td>
      </tr>`,
  );
  return card('Bulk runs', table(['Started', 'By', 'Status', 'Note'], rows, 'No bulk run yet.'));
}

/** Settings, Enrichment: each provider's state (never its key), this month's use, and the last 50 lookups. */
export function enrichmentSettingsPage(db: DatabaseSync): SafeHtml {
  const month = monthOf(configuredToday());
  const lines = db
    .prepare(
      `SELECT l.started_at, l.provider, l.company_id, c.legal_name, l.started_by, u.display_name,
              l.sent_json, l.people, l.outcome, l.message, l.units
       FROM enrichment_lookups l LEFT JOIN companies c ON c.id = l.company_id
       LEFT JOIN users u ON u.id = l.started_by
       ORDER BY l.started_at DESC, l.rowid DESC LIMIT 50`,
    )
    .all() as LookupLine[];
  const providers = table(
    ['Provider', 'Status', 'Key set', 'Field mapping', `Used in ${month}`, 'Keep provider data'],
    PROVIDER_IDS.map((id) => providerRow(db, id, month)),
    '',
  );
  return layout(
    'Enrichment',
    html`${pageHeader('Enrichment', 'Company facts from Apollo, RelPro and Vertical IQ. Only managers and admins start a lookup.')}
    ${card('Providers', html`${providers}${peopleUsage(db, month)}`)} ${recentRuns(db)}
    ${card(
      'Last 50 lookups',
      table(
        ['When', 'Company', 'Provider', 'Started by', 'Fields sent', 'Outcome', 'Units'],
        lines.map(lookupRow),
        'Nothing has been looked up yet.',
        [7],
      ),
    )}`,
  );
}
