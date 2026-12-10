import { runCommand } from '../commands/index.ts';
import { screenFileActivity } from '../commands/library.ts';
import { AppError } from '../errors.ts';
import { FilesError } from '../microsoft/files.ts';
import type { DriveItem } from '../microsoft/files.ts';
import { createViewLink, shareScope } from '../microsoft/files-share.ts';
import { viewerFolder, insideFolder } from './files-data.ts';
import type { FolderObject } from './files-data.ts';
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
async function sharedFile(context: RouteContext, object: FolderObject, itemId: string) {
  requireEnabled(context);
  const recordId = context.params.id ?? '';
  const link = viewerFolder(context, object, recordId);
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
  return { recordId, item, client };
}

async function formRoute(context: RouteContext, object: FolderObject) {
  const itemId = context.url.searchParams.get('item') ?? '';
  const { recordId, item } = await sharedFile(context, object, itemId);
  const view = sharePage({ object, recordId, fileName: item.name }, item.id, shareScope());
  return page(layout('Share a file', view));
}

async function createRoute(context: RouteContext, object: FolderObject) {
  const form = await readForm(context);
  const { recordId, item, client } = await sharedFile(context, object, form.get('item') ?? '');
  const scope = shareScope();
  const emails = scope === 'users' ? parsePeople(form.get('people') ?? '') : [];
  if (scope === 'users' && emails.length === 0) {
    throw new AppError(400, 'Name at least one person to share with');
  }
  const people = emails.join(', ');
  const input = { object, recordId, action: 'shared' as const, fileName: item.name, people };
  screenFileActivity(input);
  const address = await plainly(() => createViewLink(client, item, scope, emails));
  runCommand(context.db, context.actor, {
    command: 'fileActivity.log',
    idempotencyKey: form.get('idempotencyKey') ?? '',
    input,
  });
  const view = shareDonePage({ object, recordId, fileName: item.name }, address, people);
  return page(layout('Link ready', view));
}

const SHARED_OBJECTS: { object: FolderObject; prefix: string }[] = [
  { object: 'deal', prefix: '/deals' },
  { object: 'company', prefix: '/companies' },
  { object: 'contact', prefix: '/contacts' },
];

export const shareRoutes: Route[] = SHARED_OBJECTS.flatMap(({ object, prefix }) => {
  const pattern = `${prefix}/:id/files/share`;
  return [
    {
      method: 'GET' as const,
      pattern,
      access: 'writer' as const,
      handler: (context: RouteContext) => formRoute(context, object),
    },
    {
      method: 'POST' as const,
      pattern,
      access: 'writer' as const,
      handler: (context: RouteContext) => createRoute(context, object),
    },
  ];
});
