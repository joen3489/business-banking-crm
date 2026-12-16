import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../../auth/actor.ts';
import { configuredDateOf } from '../../dates.ts';
import { listSavedReports } from '../../reports/builder-saved.ts';
import { reportFilters } from '../../reports/filters.ts';
import { missingFieldSections } from '../../reports/missing-fields.ts';
import { REPORTS } from '../../reports/registry.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { roleMayAccess } from '../router.ts';
import { card } from './layout-widgets.ts';
import { longDate } from './record-layout.ts';

const SAVED_LIMIT = 8;

function savedReportsCard(db: DatabaseSync, actor: Actor): SafeHtml {
  const saved = listSavedReports(db, actor);
  if (saved.length === 0) {
    return card(
      'Saved reports',
      html`<p>No saved reports yet. <a href="/reports/builder">Build a report</a> and save it.</p>`,
    );
  }
  const rows = saved.slice(0, SAVED_LIMIT).map(
    (report) =>
      html`<li>
        <span class="attention-text"
          ><a class="attention-title" href="/reports/saved/${encodeURIComponent(report.id)}"
            >${report.name}</a
          >
          <div class="sub">
            ${report.ownerId === actor.id ? 'Yours' : `Shared by ${report.ownerName}`}
          </div></span
        >
      </li>`,
  );
  return card(
    `Saved reports (${saved.length})`,
    html`<ul class="attention">
        ${rows}
      </ul>
      <p class="card-link"><a href="/reports">All reports</a></p>`,
  );
}

function builtInReportsCard(actor: Actor): SafeHtml {
  const rows = REPORTS.filter((report) => roleMayAccess(report.access, actor.role)).map(
    (report) =>
      html`<li>
        <span class="attention-text"
          ><a class="attention-title" href="/reports/${report.slug}">${report.title}</a>
          <div class="sub">${report.summary}</div></span
        >
      </li>`,
  );
  return card(
    'Reports',
    html`<ul class="attention">
      ${rows}
    </ul>`,
  );
}

/** Open records the viewer can see that lack a required custom field: the Missing required fields report's rows. */
function missingFieldCount(db: DatabaseSync, actor: Actor, today: string): number {
  const params = new URLSearchParams();
  const filters = reportFilters(params, today, actor.id);
  const sections = missingFieldSections({ db, actor, today, params, filters });
  return sections.reduce((sum, section) => sum + section.rows.length, 0);
}

/** Groups of two or more active companies (same name) or contacts (same email). The directory has no walls. */
function duplicateCounts(db: DatabaseSync): { companies: number; contacts: number } {
  return db
    .prepare(
      `SELECT
         (SELECT count(*) FROM (SELECT 1 FROM companies WHERE archived_at IS NULL
            GROUP BY name_normalized HAVING count(*) > 1)) AS companies,
         (SELECT count(*) FROM (SELECT 1 FROM contact_methods m JOIN contacts t ON t.id = m.contact_id
            WHERE m.kind = 'email' AND t.archived_at IS NULL
            GROUP BY m.value_normalized HAVING count(DISTINCT t.id) > 1)) AS contacts`,
    )
    .get() as { companies: number; contacts: number };
}

type LastRun = { finished_at: string | null; status: string } | undefined;

function lastRunText(label: string, run: LastRun): string {
  if (!run?.finished_at) {
    return `${label}: none yet`;
  }
  return `${label}: ${longDate(configuredDateOf(run.finished_at))}, ${run.status}`;
}

/** When the last committed import and the last Tableau read finished. Neither holds a team's work. */
function lastRuns(db: DatabaseSync): string[] {
  const imported = db
    .prepare(
      `SELECT finished_at, 'saved' AS status FROM import_batches
       WHERE status = 'committed' ORDER BY finished_at DESC LIMIT 1`,
    )
    .get() as LastRun;
  const tableau = db
    .prepare(
      `SELECT finished_at, status FROM tableau_runs
       WHERE finished_at IS NOT NULL ORDER BY finished_at DESC LIMIT 1`,
    )
    .get() as LastRun;
  return [lastRunText('Last import', imported), lastRunText('Last Tableau read', tableau)];
}

function dataQualityCard(db: DatabaseSync, actor: Actor, today: string): SafeHtml {
  const missing = missingFieldCount(db, actor, today);
  const duplicates = duplicateCounts(db);
  const runs = lastRuns(db).map((text) => html`<li>${text}</li>`);
  return card(
    'Data quality',
    html`<ul class="data-quality">
      <li>
        <a href="/reports/missing-fields">${missing} open records missing a required field</a>
      </li>
      <li>${duplicates.companies} possible duplicate companies</li>
      <li>${duplicates.contacts} possible duplicate contacts</li>
      ${runs}
    </ul>`,
  );
}

/** An analyst's Today: their saved reports, the built-in reports and data-quality counts. */
export function analystDeskSection(db: DatabaseSync, actor: Actor, today: string): SafeHtml {
  return html`${dataQualityCard(db, actor, today)} ${savedReportsCard(db, actor)}
  ${builtInReportsCard(actor)}`;
}
