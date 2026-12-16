import type { DatabaseSync } from 'node:sqlite';
import { UNDO_DAYS } from '../../commands/import-undo.ts';
import { openUpload } from '../../import/uploads.ts';
import type { ImportSummary } from '../../import/run.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { card } from './layout-widgets.ts';
import { postForm, selectField, table } from './widgets.ts';

const KIND_LABELS: [string, string][] = [
  ['companies', 'Companies (HubSpot)'],
  ['contacts', 'Contacts (HubSpot)'],
  ['deals', 'Deals (HubSpot)'],
  ['memberships', 'Memberships (core extract)'],
  ['loans', 'Loans (core extract)'],
  ['activities', 'Notes, calls and meetings (HubSpot)'],
  ['tasks', 'Tasks (HubSpot)'],
];

/** The notices a redirect asks for with `?notice=`. */
export const IMPORT_NOTICES: Record<string, string> = {
  dryrun: 'Dry run finished. Nothing has been saved yet. Check the results, then commit.',
  committed: 'Import committed. The records are in the CRM.',
  undone: 'Import undone. The records it created are archived.',
  leftout:
    'Import committed without the refused rows. They are listed under Left out and in the failed rows file.',
};

export function noticeBlock(key: string | null): SafeHtml {
  const text = key ? IMPORT_NOTICES[key] : undefined;
  return text ? html`<p class="notice" role="status">${text}</p>` : html``;
}

/** Choose a kind and a CSV file; the CRM runs a dry run and shows what a commit would do. */
export function uploadCard(): SafeHtml {
  const kind = selectField('What is in the file', 'kind', KIND_LABELS);
  const file = html`<label
    >CSV file (up to 10 MB)<input type="file" name="file" accept=".csv,text/csv" required
  /></label>`;
  const form = postForm('/admin/imports/upload', 'Upload and check', [kind, file], undefined, {
    multipart: true,
    variant: 'primary',
  });
  return card(
    'Import a file',
    html`<p>
        Nothing is saved until you commit. Load companies before contacts, and contacts before
        deals. Load notes, calls, meetings and tasks last, so they have records to attach to. IT can
        also run imports from the command line.
      </p>
      ${form}`,
  );
}

/** The commit button with a confirm step that names the counts. Only a clean dry run has one. */
export function commitPanel(db: DatabaseSync, batchId: string, summary: ImportSummary): SafeHtml {
  if (!openUpload(db, batchId)) {
    return html``;
  }
  if ((summary.unmapped ?? []).length > 0) {
    return card(
      'Commit',
      html`<p>This file cannot be committed yet. Map the values above, then upload it again.</p>`,
    );
  }
  if (summary.errors.length > 0) {
    return leaveOutPanel(batchId, summary);
  }
  const counts = `${summary.created} new records and ${summary.updated ?? 0} updates, ${summary.skippedAlreadyImported} rows skipped because they are already imported`;
  const confirm = postForm(
    `/admin/imports/${encodeURIComponent(batchId)}/commit`,
    'Yes, commit this import',
    [],
    undefined,
    { variant: 'primary' },
  );
  return card(
    'Commit',
    html`<details class="confirm">
      <summary class="button primary">Commit this import</summary>
      <div class="confirm-body">
        <p>This will save ${counts}. You can undo it for ${UNDO_DAYS} days.</p>
        ${confirm}
      </div>
    </details>`,
  );
}

/**
 * A file with refused rows: fix it and upload again, or commit the rest and leave the refused rows
 * out. The confirm step names how many rows stay out.
 */
function leaveOutPanel(batchId: string, summary: ImportSummary): SafeHtml {
  const refused = new Set(summary.errors.map((note) => note.row)).size;
  const rows = `${refused} refused row${refused === 1 ? '' : 's'}`;
  const confirm = postForm(
    `/admin/imports/${encodeURIComponent(batchId)}/commit`,
    `Yes, commit and leave out the ${rows}`,
    [html`<input type="hidden" name="leaveOut" value="1" />`],
    undefined,
    { variant: 'primary' },
  );
  return card(
    'Commit',
    html`<p>
        Fix the rows above and upload the file again, or commit the other rows now. The ${rows} stay
        out and are kept in the failed rows file, to fix and load later.
      </p>
      <details class="confirm">
        <summary class="button">Leave out the refused rows</summary>
        <div class="confirm-body">
          <p>
            This will save ${summary.created} new records and ${summary.updated ?? 0} updates. You
            can undo it for ${UNDO_DAYS} days.
          </p>
          ${confirm}
        </div>
      </details>`,
  );
}

/** The refused rows a commit left out, by row number, so the admin can load them later. */
export function leftOutCard(summary: ImportSummary): SafeHtml {
  const rows = summary.leftOutRows ?? [];
  if (rows.length === 0) {
    return html``;
  }
  return card(
    'Left out',
    html`<p>
      Refused rows left out of this import: ${rows.join(', ')}. The Errors list says why; the failed
      rows file holds them.
    </p>`,
  );
}

type UndoState = { committed: boolean; undone: boolean; withinDays: boolean };

export function undoState(db: DatabaseSync, batchId: string, status: string): UndoState {
  const row = db
    .prepare(
      `SELECT b.finished_at AS at, (SELECT 1 FROM import_undos u WHERE u.batch_id = b.id) AS undone
       FROM import_batches b WHERE b.id = ?`,
    )
    .get(batchId) as { at: string | null; undone: number | null } | undefined;
  const age = Date.now() - Date.parse(row?.at ?? '');
  return {
    committed: status === 'committed',
    undone: row?.undone === 1,
    withinDays: age <= UNDO_DAYS * 86_400_000,
  };
}

/** "Undo this import" for a committed batch inside the window, or a note on why not. */
export function undoPanel(batchId: string, state: UndoState): SafeHtml {
  if (!state.committed) {
    return html``;
  }
  if (state.undone) {
    return card('Undo', html`<p>This import was undone. The records it created are archived.</p>`);
  }
  if (!state.withinDays) {
    return card(
      'Undo',
      html`<p>This import is older than ${UNDO_DAYS} days and cannot be undone.</p>`,
    );
  }
  const form = postForm(
    `/admin/imports/${encodeURIComponent(batchId)}/undo`,
    'Yes, undo this import',
    [],
    undefined,
    { variant: 'danger', small: false },
  );
  return card(
    'Undo',
    html`<p>
        Archives every company, contact, deal, membership, loan, note, call, meeting and task this
        import created. If a person has changed or added to any of them, the undo is refused and
        says which.
      </p>
      <details class="confirm">
        <summary class="button danger">Undo this import</summary>
        <div class="confirm-body">
          <p>Are you sure?</p>
          ${form}
        </div>
      </details>`,
  );
}

/** Rows a re-import updated: an undo leaves them as they are, with what they held before. */
export function notUndoneCard(summary: ImportSummary): SafeHtml {
  const held = new Set((summary.conflicts ?? []).map((note) => note.row));
  const rows = (summary.changed ?? [])
    .filter((note) => !held.has(note.row))
    .flatMap((note) =>
      note.fields.map(
        (field) =>
          html`<tr>
            <td>${note.row}</td>
            <td>${note.key}</td>
            <td>${field.label}</td>
            <td>${field.crm}</td>
            <td>${field.to}</td>
            <td>Not undone: changed by this import</td>
          </tr>`,
      ),
    );
  if (rows.length === 0) {
    return html``;
  }
  const headers = ['Row', 'Source ID', 'Field', 'Value before', 'Value now', 'Undo'];
  return card('Records this import updated', table(headers, rows, ''));
}
