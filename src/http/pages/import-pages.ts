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
      <a href="/admin/imports/${encodeURIComponent(batch.id)}">${batch.label}</a>
      ${summary?.columnWarning ? pill('Columns dropped', 'warn') : ''}
    </td>
    <td>${pill(words(batch.status), TONES[batch.status] ?? 'neutral')}</td>
    <td>${batch.started_at.slice(0, 16).replace('T', ' ')}</td>
    <td>${batch.actor_name ?? ''}</td>
    ${figures.map((figure) => html`<td>${figure}</td>`)}
  </tr>`;
}

/** Every import batch, newest first. Batches are made by the command line, never by upload. */
export function importsPage(db: DatabaseSync): SafeHtml {
  const batches = db
    .prepare(
      `SELECT b.id, b.label, b.status, b.started_at, b.summary, u.display_name AS actor_name
       FROM import_batches b LEFT JOIN users u ON u.id = b.actor_id
       WHERE b.source_dir_name <> 'tableau'
       ORDER BY b.started_at DESC, b.id`,
    )
    .all() as BatchRow[];
  const headers = [
    'Import',
    'Status',
    'Started',
    'By',
    'Rows',
    'Created',
    'Skipped',
    'Duplicates',
    'Errors',
  ];
  return layout(
    'Imports',
    html`${pageHeader('Imports', 'Run from the command line: npm run import. Dry runs change nothing. Mappings below translate HubSpot values, pipelines and stages.')}
    ${listCard(table(headers, batches.map(batchRow), 'No imports yet.', [5, 6, 7, 8, 9]))}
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
function errorsCard(summary: ImportSummary): SafeHtml {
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
    ? html`<p>Failed rows saved to <code>${summary.failedRowsFile}</code></p>`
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

export function importDetailPage(db: DatabaseSync, id: string): SafeHtml {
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
  const counts = [
    ['Rows read', summary.rowsRead],
    ['Created', summary.created],
    ['Skipped, already imported', summary.skippedAlreadyImported],
    ['Existing records updated', summary.updated ?? 0],
    ['Blank rows skipped', summary.blankRows ?? 0],
  ].map(
    ([label, value]) =>
      html`<tr>
        <td>${label}</td>
        <td>${value}</td>
      </tr>`,
  );
  const dropped = summary.droppedColumns.map(
    (name) =>
      html`<tr>
        <td>
          ${isSensitiveHeader(name) ? `${name} (looks like an account, routing or tax number)` : name}
        </td>
      </tr>`,
  );
  return layout(
    batch.label,
    html`${breadcrumb('Imports', '/admin/imports', batch.label)}
    ${pageHeader(batch.label, summary.file, undefined, pill(words(batch.status), TONES[batch.status] ?? 'neutral'))}
    ${columnWarningBlock(summary)} ${card('Counts', table(['Measure', 'Rows'], counts, ''))}
    ${changesCard('Changed since the last import', summary.changed ?? [], 'No changed rows.')}
    ${changesCard('CRM edits kept (not overwritten)', summary.conflicts ?? [], 'No conflicts.')}
    ${unmappedCard(summary)} ${duplicatesCard(summary)} ${errorsCard(summary)}
    ${sectionTable('Warnings', summary.warnings, 'No warnings.')}
    ${card('Columns not read (not part of the mapping)', table(['Column'], dropped, 'None.'))}`,
  );
}
