import type { ComposeContext } from './email-data.ts';
import { runCommand } from '../commands/index.ts';
import { screenFileActivity } from '../commands/library.ts';
import { isEmail } from '../domain/normalize.ts';
import { AppError } from '../errors.ts';
import { FilesError } from '../microsoft/files.ts';
import type { DriveItem } from '../microsoft/files.ts';
import { createViewLink } from '../microsoft/files-share.ts';
import { parseAddresses, requireKnownRecipients, unknownCc } from '../mail/recipients.ts';
import { insideFolder, viewerFolder } from './files-data.ts';
import { plainly, requireClient } from './files-support.ts';
import { redirect } from './forms.ts';
import type { RouteContext, RouteResult } from './router.ts';

/** The most the typed message may weigh when it travels in the address of the reloaded page. */
const MAX_QUERY_CHARS = 7000;
const KEPT_FIELDS = ['to', 'cc', 'subject', 'body', 'template', 'file', 'library'];

type Compose = { context: ComposeContext; action: string };

/** Splits "pat.lee" into a first and last name; one word is a last name. */
function nameFromAddress(address: string): { firstName: string | null; lastName: string } {
  const words = (address.split('@')[0] ?? '')
    .split(/[._-]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1));
  const [first, ...rest] = words;
  if (rest.length === 0) {
    return { firstName: null, lastName: first ?? address };
  }
  return { firstName: first ?? null, lastName: rest.join(' ') };
}

/** Makes a contact on the record's company for each Cc address that is not one yet. */
export function addCcContacts(
  context: RouteContext,
  compose: ComposeContext,
  draft: { to: string[]; cc: string[] },
) {
  const strangers = unknownCc(context.db, draft.cc);
  const bad = strangers.find((address) => !isEmail(address));
  if (bad) {
    throw new AppError(400, `“${bad}” is not an email address`);
  }
  for (const address of strangers) {
    runCommand(context.db, context.actor, {
      command: 'contact.create',
      idempotencyKey: crypto.randomUUID(),
      input: {
        ...nameFromAddress(address),
        email: address,
        companyId: compose.companyId,
        role: 'other',
      },
    });
  }
  requireKnownRecipients(context.db, draft.to, draft.cc);
}

async function fileToShare(context: RouteContext, compose: ComposeContext, itemId: string) {
  const link = viewerFolder(context, compose.object, compose.recordId);
  if (!link || !itemId) {
    throw new AppError(404, 'No such file');
  }
  const client = await requireClient(context);
  const item = await plainly(async (): Promise<DriveItem> => {
    const found = await client.getItem(link.drive_id, itemId);
    if (found.isFolder || !(await insideFolder(client, link, found))) {
      throw new FilesError('no-access', 'No access in OneDrive');
    }
    return found;
  });
  return { client, item };
}

function reloadWithLink(target: Compose, form: URLSearchParams, link: URLSearchParams) {
  const query = new URLSearchParams({
    _find: 'insert',
    _form: target.action,
    _page: target.action,
  });
  for (const name of KEPT_FIELDS) {
    query.set(name, form.get(name) ?? '');
  }
  for (const [name, value] of link) {
    query.set(name, value);
  }
  if (query.toString().length > MAX_QUERY_CHARS) {
    throw new AppError(
      400,
      'The message is too long to keep while adding a link. Shorten it first.',
    );
  }
  return redirect(`${target.action}?${query.toString()}`);
}

/**
 * Makes a view link that only the people in To can open, logs that the file was shared, and returns
 * to the compose page with the link in the message. The banker's own OneDrive token does the work.
 */
export async function shareWithRecipients(
  context: RouteContext,
  target: Compose,
  form: URLSearchParams,
): Promise<RouteResult> {
  const to = parseAddresses(form.get('to') ?? '');
  requireKnownRecipients(context.db, to, []);
  const { client, item } = await fileToShare(context, target.context, form.get('shareFile') ?? '');
  const { object, recordId } = target.context;
  const input = {
    object,
    recordId,
    action: 'shared' as const,
    fileName: item.name,
    people: to.join(', '),
  };
  screenFileActivity(input);
  const address = await plainly(() => createViewLink(client, item, 'users', to));
  runCommand(context.db, context.actor, {
    command: 'fileActivity.log',
    idempotencyKey: crypto.randomUUID(),
    input,
  });
  return reloadWithLink(
    target,
    form,
    new URLSearchParams({ insertName: item.name, insertUrl: address }),
  );
}
