import type { DatabaseSync } from 'node:sqlite';
import { AppError } from '../../errors.ts';
import { isSensitiveHeader } from '../../import/mappings.ts';
import type { ImportSummary } from '../../import/run.ts';
import type { FieldChange } from '../../import/update-plan.ts';
import { html, layout } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { mappingCards } from './import-mappings.ts';
import { card, listCard, pageHeader, pill, words } from './layout-widgets.ts';
import { breadcrumb } from './record-layout.ts';
import { table } from './widgets.ts';
import {
  commitPanel,
  leftOutCard,
  noticeBlock,
  notUndoneCard,
  undoPanel,
  undoState,
  uploadCard,
} from './import-upload-pages.ts';

type ListOptions = { includeEnrichment?: boolean; notice?: string | null; error?: string };
import { whenTag } from './when.ts';

type BatchRow = {
  id: string;
  label: string;
  status: string;
  started_at: string;
  summary: string | null;
  actor_name: string | null;
};

function parseSummary(text: string | null): ImportSummary | null {
  return text ? (JSON.parse(text) as ImportSummary) : null;
}

const TONES: Record<string, 'good' | 'warn' | 'neutral'> = {
  committed: 'good',
  failed: 'warn',
  dry_run: 'neutral',
};

function batchRow(batch: BatchRow): SafeHtml {
  const summary = parseSummary(batch.summary);
  const figures = summary
    ? [
        summary.rowsRead,
        summary.created,
        summary.skippedAlreadyImported,
        summary.duplicates.length,
        summary.errors.length,
      ]
    : [];
  return html`<tr>
    <td>
      <a href="/admin/imports/${encodeURIComponent(batch.id)}">${summary?.file ?? batch.label}</a>
      ${summary?.columnWarning ? pill('Columns dropped', 'warn') : ''}
    </td>
    <td>${summary ? words(summary.kind) : batch.label}</td>
    <td>${pill(words(batch.status), TONES[batch.status] ?? 'neutral')}</td>
    <td>${whenTag(batch.started_at)}</td>
    <td>${batch.actor_name ?? ''}</td>
    ${figures.map((figure) => html`<td>${figure}</td>`)}
  </tr>`;
}

/** Every import batch, newest first. Enrichment lookups are left out unless asked for. */
export function importsPage(db: DatabaseSync, options: ListOptions = {}): SafeHtml {
  const batches = db
    .prepare(
      `SELECT b.id, b.label, b.status, b.started_at, b.summary, u.display_name AS actor_name
       FROM import_batches b LEFT JOIN users u ON u.id = b.actor_id
       WHERE b.source_dir_name <> 'tableau' AND (?1 = 1 OR b.source_dir_name <> 'enrichment')
       ORDER BY b.started_at DESC, b.id`,
    )
    .all(options.includeEnrichment ? 1 : 0) as BatchRow[];
  const headers = [
    'File',
    'Kind',
    'Status',
    'Started',
    'By',
    'Rows',
    'Created',
    'Skipped',
    'Duplicates',
    'Errors',
  ];
  const toggle = options.includeEnrichment
    ? html`<a href="/admin/imports">Hide enrichment lookups</a>`
    : html`<a href="/admin/imports?enrichment=1">Include enrichment lookups</a>`;
  return layout(
    'Imports',
    html`${pageHeader('Imports', 'Upload a file to check it first. Nothing is saved until you commit. Mappings below translate HubSpot values, pipelines and stages.')}
      ${noticeBlock(options.notice ?? null)}
      ${options.error ? html`<p class="notice error" role="alert">${options.error}</p>` : ''}
      ${uploadCard()}
      ${listCard(table(headers, batches.map(batchRow), 'No imports yet.', [5, 6, 7, 8, 9]))}
      <p>${toggle}</p>
      ${mappingCards(db)}`,
  );
}

function noteRows(notes: { row: number; message: string }[]): SafeHtml[] {
  return notes.map(
    (note) =>
      html`<tr>
        <td>${note.row}</td>
        <td>${note.message}</td>
      </tr>`,
  );
}

function sectionTable(title: string, notes: { row: number; message: string }[], empty: string) {
  return card(title, table(['Row', 'Message'], noteRows(notes), empty));
}

/** An existing record by name, linked to its page. */
function recordLink(kind: string, found: { id: string; name: string }): SafeHtml {
  const base = kind === 'contacts' ? '/contacts' : '/companies';
  return html`<a href="${base}/${encodeURIComponent(found.id)}">${found.name}</a> `;
}

function duplicatesCard(summary: ImportSummary): SafeHtml {
  const rows = summary.duplicates.map((duplicate) => {
    const existing = duplicate.existing ?? duplicate.existingIds.map((id) => ({ id, name: id }));
    return html`<tr>
      <td>${duplicate.row}</td>
      <td>${duplicate.field}</td>
      <td>${duplicate.value}</td>
      <td>${existing.map((found) => recordLink(summary.kind, found))}</td>
      <td>${duplicate.earlierRows.join(', ')}</td>
    </tr>`;
  });
  const headers = ['Row', 'Matched on', 'Value', 'Existing record', 'Same as earlier rows'];
  return card(
    'Duplicates (created as separate records, never merged)',
    table(headers, rows, 'No duplicates found.'),
  );
}

/** Each problem of each failed row, with the source's own record ID and the record's name. */
function errorsCard(summary: ImportSummary, batchId: string): SafeHtml {
  const rows = summary.errors.map(
    (note) =>
      html`<tr>
        <td>${note.row}</td>
        <td>${note.key ?? ''}</td>
        <td>${note.name ?? ''}</td>
        <td>${note.message}</td>
      </tr>`,
  );
  const saved = summary.failedRowsFile
    ? html`<p>
        <a class="button small" href="/admin/imports/${encodeURIComponent(batchId)}/failed-rows"
          >Download the failed rows (CSV)</a
        >
      </p>`
    : '';
  return card(
    'Errors',
    html`${table(['Row', 'Record ID', 'Name', 'Message'], rows, 'No errors.')} ${saved}`,
  );
}

/** Leads the batch page when columns are dropped or expected columns are missing. */
function columnWarningBlock(summary: ImportSummary): SafeHtml {
  return summary.columnWarning
    ? html`<p class="notice error" role="alert">${summary.columnWarning}</p>`
    : html``;
}

type FieldNotes = { row: number; key: string; fields: FieldChange[] }[];

function changesCard(title: string, notes: FieldNotes, empty: string): SafeHtml {
  const rows = notes.flatMap((note) =>
    note.fields.map(
      (field) =>
        html`<tr>
          <td>${note.row}</td>
          <td>${note.key}</td>
          <td>${field.label}</td>
          <td>${field.from}</td>
          <td>${field.to}</td>
          <td>${field.crm}</td>
        </tr>`,
    ),
  );
  const headers = ['Row', 'Source ID', 'Field', 'Last import', 'This file', 'In the CRM now'];
  return card(title, table(headers, rows, empty));
}

function unmappedCard(summary: ImportSummary): SafeHtml {
  const rows = (summary.unmapped ?? []).map(
    (item) =>
      html`<tr>
        <td>${words(item.kind)}</td>
        <td>${item.value}</td>
        <td>${item.rows.join(', ')}</td>
      </tr>`,
  );
  return card(
    'Values with no mapping (the run stopped)',
    table(['Kind', 'Value', 'Rows'], rows, 'None.'),
  );
}

function errorBlock(message: string | undefined): SafeHtml {
  return message ? html`<p class="notice error" role="alert">${message}</p>` : html``;
}

function countRows(summary: ImportSummary): SafeHtml[] {
  const counts = [
    ['Rows read', summary.rowsRead],
    ['Created', summary.created],
    ['Skipped, already imported', summary.skippedAlreadyImported],
    ['Existing records updated', summary.updated ?? 0],
    ['Blank rows skipped', summary.blankRows ?? 0],
  ];
  return counts.map(
    ([label, value]) =>
      html`<tr>
        <td>${label}</td>
        <td>${value}</td>
      </tr>`,
  );
}

function droppedRows(summary: ImportSummary): SafeHtml[] {
  return summary.droppedColumns.map(
    (name) =>
      html`<tr>
        <td>
          ${isSensitiveHeader(name) ? `${name} (looks like an account, routing or tax number)` : name}
        </td>
      </tr>`,
  );
}

export function importDetailPage(
  db: DatabaseSync,
  id: string,
  options: { notice?: string | null; error?: string } = {},
): SafeHtml {
  const batch = db
    .prepare(
      'SELECT id, label, status, started_at, summary, NULL AS actor_name FROM import_batches WHERE id = ?',
    )
    .get(id) as BatchRow | undefined;
  if (!batch) {
    throw new AppError(404, 'Import not found');
  }
  const summary = parseSummary(batch.summary);
  if (!summary) {
    return layout(
      'Import',
      html`${breadcrumb('Imports', '/admin/imports', batch.label)} ${pageHeader(batch.label)}`,
    );
  }
  const counts = countRows(summary);
  const dropped = droppedRows(summary);
  return layout(
    batch.label,
    html`${breadcrumb('Imports', '/admin/imports', batch.label)}
    ${pageHeader(batch.label, summary.file, undefined, pill(words(batch.status), TONES[batch.status] ?? 'neutral'))}
    ${noticeBlock(options.notice ?? null)} ${errorBlock(options.error)}
    ${commitPanel(db, batch.id, summary)} ${leftOutCard(summary)}
    ${undoPanel(batch.id, undoState(db, batch.id, batch.status))} ${columnWarningBlock(summary)}
    ${card('Counts', table(['Measure', 'Rows'], counts, ''))}
    ${changesCard('Changed since the last import', summary.changed ?? [], 'No changed rows.')}
    ${changesCard('CRM edits kept (not overwritten)', summary.conflicts ?? [], 'No conflicts.')}
    ${unmappedCard(summary)} ${duplicatesCard(summary)} ${errorsCard(summary, batch.id)}
    ${batch.status === 'committed' ? notUndoneCard(summary) : ''}
    ${sectionTable('Warnings', summary.warnings, 'No warnings.')}
    ${card('Columns not read (not part of the mapping)', table(['Column'], dropped, 'None.'))}`,
  );
}
