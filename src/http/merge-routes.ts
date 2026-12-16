import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { runCommand } from '../commands/index.ts';
import { COMPANY_FIELDS, CONTACT_FIELDS } from '../commands/merge-fields.ts';
import { COMPANY_MOVES, CONTACT_MOVES } from '../commands/merge-moves.ts';
import { UNDO_DAYS } from '../commands/merge.ts';
import { AppError } from '../errors.ts';
import { parseExpectedVersion, readForm, redirect, runForm, page } from './forms.ts';
import { html } from './html.ts';
import type { SafeHtml } from './html.ts';
import { mergePickerPage, mergePreviewPage } from './pages/merge.ts';
import type { MergeKind } from './pages/merge.ts';
import { postForm } from './pages/widgets.ts';
import { companyPath, contactPath } from './paths.ts';
import type { Route, RouteContext } from './router.ts';

export const COMPANY_MERGE: MergeKind = {
  type: 'company',
  table: 'companies',
  plural: 'companies',
  nameColumn: 'legal_name',
  path: companyPath,
  fields: COMPANY_FIELDS,
  moves: COMPANY_MOVES,
};
export const CONTACT_MERGE: MergeKind = {
  type: 'contact',
  table: 'contacts',
  plural: 'people',
  nameColumn: 'display_name',
  path: contactPath,
  fields: CONTACT_FIELDS,
  moves: CONTACT_MOVES,
};

type MergeRecord = {
  id: string;
  survivor_id: string;
  loser_id: string;
  merged_at: string;
  undone_at: string | null;
};

const DAY_MS = 86_400_000;

/** The old address of a merged-away record leads to the record it was merged into. */
export function mergedRedirect(db: DatabaseSync, kind: MergeKind, id: string) {
  const row = db
    .prepare(
      `SELECT m.id FROM merges m JOIN ${kind.table} x ON x.id = m.loser_id
       WHERE m.record_type = ? AND m.loser_id = ? AND m.undone_at IS NULL AND x.merged_into_id IS NOT NULL`,
    )
    .get(kind.type, id) as { id: string } | undefined;
  const target = db.prepare(`SELECT merged_into_id AS id FROM ${kind.table} WHERE id = ?`).get(id);
  const survivor = (target as { id: string | null } | undefined)?.id;
  return survivor ? redirect(`${kind.path(survivor)}?merged=${row?.id ?? ''}`) : undefined;
}

function undoButton(kind: MergeKind, actor: Actor, merge: MergeRecord): SafeHtml {
  const age = Date.now() - Date.parse(merge.merged_at);
  const open = merge.undone_at === null && age <= UNDO_DAYS * DAY_MS;
  if (!open || (actor.role !== 'admin' && actor.role !== 'manager')) {
    return html``;
  }
  const field = html`<input type="hidden" name="mergeId" value="${merge.id}" />`;
  return postForm(kind.path(merge.survivor_id, '/unmerge'), 'Undo merge', [field]);
}

/** The line a page shows after a merge or an undo, with Undo while it is allowed. */
export function mergeNotice(
  db: DatabaseSync,
  actor: Actor,
  url: URL,
  kind: MergeKind,
): SafeHtml | undefined {
  if (url.searchParams.get('unmerged') !== null) {
    return html`<p class="notice" role="status">Merge undone. Both records are back.</p>`;
  }
  const merge = db
    .prepare('SELECT * FROM merges WHERE id = ? AND record_type = ?')
    .get(url.searchParams.get('merged') ?? '', kind.type) as MergeRecord | undefined;
  if (!merge) {
    return undefined;
  }
  const name = (id: string) =>
    (
      db.prepare(`SELECT ${kind.nameColumn} AS name FROM ${kind.table} WHERE id = ?`).get(id) as {
        name: string;
      }
    ).name;
  return html`<div class="notice" role="status">
    <p>${name(merge.loser_id)} was merged into ${name(merge.survivor_id)}.</p>
    ${undoButton(kind, actor, merge)}
  </div>`;
}

function takenFields(form: URLSearchParams): string[] {
  return [...form.entries()]
    .filter(([name, value]) => name.startsWith('take_') && value === 'loser')
    .map(([name]) => name.slice('take_'.length));
}

async function runMerge(context: RouteContext, kind: MergeKind) {
  const form = await readForm(context);
  const loserId = context.params.id ?? '';
  const result = runCommand(context.db, context.actor, {
    command: `${kind.type}.merge`,
    idempotencyKey: form.get('idempotencyKey') ?? '',
    expectedVersion: parseExpectedVersion(form.get('expectedVersion')),
    input: {
      survivorId: form.get('survivorId') ?? '',
      loserId,
      takeFromLoser: takenFields(form),
    },
  }) as { id: string; mergeId: string };
  return redirect(`${kind.path(result.id)}?merged=${result.mergeId}`);
}

function kindRoutes(kind: MergeKind, base: string): Route[] {
  return [
    {
      method: 'GET',
      pattern: `${base}/:id/merge`,
      access: 'manager',
      handler: (context) => {
        const id = context.params.id ?? '';
        const into = context.url.searchParams.get('into');
        if (into === id) {
          throw new AppError(400, 'Choose a different record to keep.');
        }
        return page(
          into
            ? mergePreviewPage(context.db, context.actor, kind, { survivor: into, loser: id })
            : mergePickerPage(
                context.db,
                context.actor,
                kind,
                id,
                context.url.searchParams.get('q') ?? '',
              ),
        );
      },
    },
    {
      method: 'POST',
      pattern: `${base}/:id/merge`,
      access: 'manager',
      handler: (context) => runMerge(context, kind),
    },
    {
      method: 'POST',
      pattern: `${base}/:id/unmerge`,
      access: 'manager',
      handler: async (context) => {
        const form = await readForm(context);
        const undone = await runForm(
          context,
          `${kind.type}.undoMerge`,
          {},
          { id: form.get('mergeId') ?? '' },
        );
        return redirect(`${kind.path(undone.id)}?unmerged=1`);
      },
    },
  ];
}

export const mergeRoutes: Route[] = [
  ...kindRoutes(COMPANY_MERGE, '/companies'),
  ...kindRoutes(CONTACT_MERGE, '/contacts'),
];
