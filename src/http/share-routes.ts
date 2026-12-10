import { runCommand } from '../commands/index.ts';
import { AppError } from '../errors.ts';
import { FilesError } from '../microsoft/files.ts';
import type { DriveItem } from '../microsoft/files.ts';
import { createViewLink, shareScope } from '../microsoft/files-share.ts';
import { folderLink, insideFolder } from './files-data.ts';
import { plainly, requireClient, requireEnabled } from './files-support.ts';
import { page, readForm } from './forms.ts';
import { layout } from './html.ts';
import { shareDonePage, sharePage } from './pages/file-share.ts';
import type { Route, RouteContext } from './router.ts';

const EMAIL = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;
const MAX_PEOPLE = 10;

/** The addresses typed into the people box; anything that is not an address is refused. */
export function parsePeople(raw: string): string[] {
  const emails = raw
    .split(/[\s,;]+/)
    .map((piece) => piece.trim().toLowerCase())
    .filter(Boolean);
  if (emails.length > MAX_PEOPLE || emails.some((email) => !EMAIL.test(email))) {
    throw new AppError(400, `Enter up to ${MAX_PEOPLE} email addresses, separated by commas`);
  }
  return [...new Set(emails)];
}

/** The file to share: inside the deal's linked folder, read with the sharer's own token. */
async function sharedFile(context: RouteContext, itemId: string) {
  requireEnabled(context);
  const dealId = context.params.id ?? '';
  const link = folderLink(context.db, 'deal', dealId);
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
  return { dealId, item, client };
}

async function formRoute(context: RouteContext) {
  const { dealId, item } = await sharedFile(context, context.url.searchParams.get('item') ?? '');
  const view = sharePage({ dealId, fileName: item.name }, item.id, shareScope());
  return page(layout('Share a file', view));
}

async function createRoute(context: RouteContext) {
  const form = await readForm(context);
  const { dealId, item, client } = await sharedFile(context, form.get('item') ?? '');
  const scope = shareScope();
  const emails = scope === 'users' ? parsePeople(form.get('people') ?? '') : [];
  if (scope === 'users' && emails.length === 0) {
    throw new AppError(400, 'Name at least one person to share with');
  }
  const address = await plainly(() => createViewLink(client, item, scope, emails));
  const people = emails.join(', ');
  runCommand(context.db, context.actor, {
    command: 'fileActivity.log',
    idempotencyKey: form.get('idempotencyKey') ?? '',
    input: { object: 'deal', recordId: dealId, action: 'shared', fileName: item.name, people },
  });
  const view = shareDonePage({ dealId, fileName: item.name }, address, people);
  return page(layout('Link ready', view));
}

export const shareRoutes: Route[] = [
  { method: 'GET', pattern: '/deals/:id/files/share', access: 'writer', handler: formRoute },
  { method: 'POST', pattern: '/deals/:id/files/share', access: 'writer', handler: createRoute },
];
