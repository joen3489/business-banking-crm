import { AppError } from '../errors.ts';
import { readForm, redirect } from './forms.ts';
import {
  BULK_KINDS,
  KIND_INFO,
  assertManagesOwner,
  moveRecords,
  previousOwners,
} from './bulk-owner.ts';
import type { BulkKind, MoveResult } from './bulk-owner.ts';
import { NOTICE_PARAMS } from './pages/sorting.ts';
import type { Route, RouteContext } from './router.ts';

const MOST_AT_ONCE = 200;

function kindOf(context: RouteContext): BulkKind {
  const kind = BULK_KINDS.find((name) => name === context.params.kind);
  if (!kind) {
    throw new AppError(404, 'Not found');
  }
  return kind;
}

/** The list page the form was on, so filters and sorting survive; never an address outside the list. */
function backTo(form: URLSearchParams, kind: BulkKind): URL {
  const given = new URL(form.get('_page') ?? '', 'http://local');
  const url = given.pathname === `/${kind}` ? given : new URL(`/${kind}`, 'http://local');
  for (const name of NOTICE_PARAMS) {
    url.searchParams.delete(name);
  }
  return url;
}

function withNotice(url: URL, result: MoveResult, ownerId: string | null, ids: string[]): string {
  if (result.moved.length > 0) {
    url.searchParams.set('moved', ids.join(','));
    url.searchParams.set('to', ownerId ?? 'none');
  }
  if (result.skipped.length > 0) {
    url.searchParams.set('skipped', String(result.skipped.length));
    url.searchParams.set('why', [...new Set(result.skipped)].join(','));
  }
  return `${url.pathname}${url.search}`;
}

function idsFrom(form: URLSearchParams, name: string): string[] {
  const ids = [...new Set(form.getAll(name).filter(Boolean))];
  if (ids.length === 0) {
    throw new AppError(400, 'Tick at least one row first');
  }
  if (ids.length > MOST_AT_ONCE) {
    throw new AppError(400, `Move at most ${MOST_AT_ONCE} records at a time`);
  }
  return ids;
}

async function setOwner(context: RouteContext) {
  const kind = kindOf(context);
  const form = await readForm(context);
  const ids = idsFrom(form, KIND_INFO[kind].field);
  const ownerId = form.get('ownerId') || null;
  if (ownerId === null) {
    throw new AppError(400, 'Choose who should own them');
  }
  assertManagesOwner(context.db, context.actor, ownerId);
  const result = moveRecords(
    context.db,
    context.actor,
    kind,
    ids.map((id) => ({ id, ownerId })),
  );
  const moved = ids.filter((id) => result.moved.includes(id));
  return redirect(withNotice(backTo(form, kind), result, ownerId, moved));
}

async function undoOwner(context: RouteContext) {
  const kind = kindOf(context);
  const form = await readForm(context);
  const ids = idsFrom(form, 'id');
  const restores = previousOwners(context.db, context.actor, kind, ids, form.get('to') ?? '');
  moveRecords(context.db, context.actor, kind, restores);
  const back = backTo(form, kind);
  return redirect(`${back.pathname}${back.search}`);
}

export const bulkOwnerRoutes: Route[] = [
  { method: 'POST', pattern: '/owners/bulk/:kind', access: 'manager', handler: setOwner },
  { method: 'POST', pattern: '/owners/bulk/:kind/undo', access: 'manager', handler: undoOwner },
];
