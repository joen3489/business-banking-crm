import { randomUUID } from 'node:crypto';
import { runCommand } from '../commands/index.ts';
import { connectDemoOutlook } from '../demo/runtime.ts';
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

/**
 * In the demo, turning the list on reads the fictional inbox again (a disconnect and connect, as a
 * banker could do by hand), so the list shows its senders at once instead of after new mail arrives.
 */
async function rereadDemoInbox(context: RouteContext): Promise<void> {
  const connection = context.db
    .prepare(
      "SELECT id FROM mail_connections WHERE user_id = ? AND status = 'active' AND keep_unlogged = 1",
    )
    .get(context.actor.id) as { id: string } | undefined;
  if (!connection) {
    return;
  }
  runCommand(context.db, context.actor, {
    command: 'mail.disconnect',
    idempotencyKey: randomUUID(),
    input: { id: connection.id },
  });
  await connectDemoOutlook(context.db, context.auth, context.actor);
}

async function settingRoute(context: RouteContext) {
  await runForm(context, 'mailUnlogged.setting', { enabled: 'flag' });
  if (context.auth.mode === 'demo') {
    await rereadDemoInbox(context);
  }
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
