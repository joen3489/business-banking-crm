import { randomUUID } from 'node:crypto';
import { runCommand } from '../commands/index.ts';
import { AppError } from '../errors.ts';
import {
  dealNameFrom,
  guessCompany,
  ownUnloggedRow,
  splitName,
  unloggedList,
} from '../mail/unlogged.ts';
import { page, readForm, redirect, runForm } from './forms.ts';
import { UNLOGGED_NOTICES, UNLOGGED_PATH, unloggedPage } from './pages/mail-unlogged.ts';
import { newContactPage } from './pages/contacts.ts';
import { newRelationshipPage } from './pages/relationship-new.ts';
import type { Route, RouteContext } from './router.ts';

function listRoute(context: RouteContext) {
  const connectionId = context.url.searchParams.get('connection');
  const list = unloggedList(context.db, context.actor, connectionId);
  const notice = UNLOGGED_NOTICES[context.url.searchParams.get('notice') ?? ''];
  return page(unloggedPage(list, list.ownerId === context.actor.id, notice));
}

function contactRoute(context: RouteContext) {
  const row = ownUnloggedRow(context.db, context.actor, context.params.id ?? '');
  const prefill = {
    ...splitName(row.from_name),
    email: row.from_address,
    companyId: guessCompany(context.db, row.from_address),
    unloggedId: row.id,
  };
  return page(newContactPage(context.db, context.url, prefill));
}

function relationshipRoute(context: RouteContext) {
  const row = ownUnloggedRow(context.db, context.actor, context.params.id ?? '');
  const { firstName, lastName } = splitName(row.from_name);
  return page(
    newRelationshipPage(context.db, {
      secondFirstName: firstName,
      secondLastName: lastName,
      secondEmail: row.from_address,
      dealName: dealNameFrom(row.subject),
      unloggedId: row.id,
    }),
  );
}

async function settingRoute(context: RouteContext) {
  await runForm(context, 'mailUnlogged.setting', { enabled: 'flag' });
  return redirect('/me/outlook?notice=setting');
}

async function dismissRoute(context: RouteContext) {
  await runForm(context, 'mailUnlogged.dismiss', {}, { id: context.params.id });
  return redirect(`${UNLOGGED_PATH}?notice=removed`);
}

/**
 * After a contact or relationship made from a list row is saved, removes that row. A row that is
 * already gone, or is not the banker's own, changes nothing: the save has already happened.
 */
export async function clearSavedRow(context: RouteContext): Promise<void> {
  const unloggedId = (await readForm(context)).get('unloggedId');
  if (!unloggedId) {
    return;
  }
  try {
    runCommand(context.db, context.actor, {
      command: 'mailUnlogged.dismiss',
      idempotencyKey: randomUUID(),
      input: { id: unloggedId },
    });
  } catch (error) {
    if (!(error instanceof AppError) || error.status !== 404) {
      throw error;
    }
  }
}

export const mailUnloggedRoutes: Route[] = [
  { method: 'GET', pattern: UNLOGGED_PATH, handler: listRoute },
  { method: 'POST', pattern: `${UNLOGGED_PATH}/setting`, access: 'writer', handler: settingRoute },
  {
    method: 'GET',
    pattern: `${UNLOGGED_PATH}/:id/contact`,
    access: 'writer',
    handler: contactRoute,
  },
  {
    method: 'GET',
    pattern: `${UNLOGGED_PATH}/:id/relationship`,
    access: 'writer',
    handler: relationshipRoute,
  },
  {
    method: 'POST',
    pattern: `${UNLOGGED_PATH}/:id/dismiss`,
    access: 'writer',
    handler: dismissRoute,
  },
];
