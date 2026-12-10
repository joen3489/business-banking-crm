import { randomUUID } from 'node:crypto';
import { SIGHT_CHECKED } from '../auth/scope.ts';
import { requireHandOff, requireShareTarget } from '../commands/folder-copy.ts';
import { runCommand } from '../commands/index.ts';
import { AppError } from '../errors.ts';
import { copyStatus, inviteEditor, startCopy } from '../microsoft/files-share.ts';
import { ensureFolderPath, safeName } from '../microsoft/files-write.ts';
import { viewerFiles } from '../microsoft/viewer.ts';
import { viewerFolder } from './files-data.ts';
import type { FolderLink } from './files-data.ts';
import { parentPath, plainly, requireClient, requireEnabled } from './files-support.ts';
import { readForm, redirect } from './forms.ts';
import { html } from './html.ts';
import type { SafeHtml } from './html.ts';
import { dealPath } from './paths.ts';
import { postForm } from './pages/widgets.ts';
import type { Route, RouteContext } from './router.ts';

type Names = { owner: string | null; holder: string; ownerName: string };

function names(context: RouteContext, link: FolderLink, dealId: string): Names {
  const row = context.db
    .prepare(
      `SELECT ${SIGHT_CHECKED} d.owner_id AS owner, u.display_name AS holder,
         COALESCE((SELECT display_name FROM users WHERE id = d.owner_id), '') AS ownerName
       FROM deals d, users u WHERE d.id = ? AND u.id = (
         SELECT owner_user_id FROM record_folders WHERE id = ?)`,
    )
    .get(dealId, link.id) as Names | undefined;
  return {
    owner: row?.owner ?? null,
    holder: row?.holder ?? 'the previous owner',
    ownerName: row?.ownerName ?? 'the new owner',
  };
}

const copyAction = (dealId: string) => dealPath(dealId, '/files/copy');

/** Finishes a copy that Microsoft has completed: the deal now points at the new folder. */
async function finishCopy(context: RouteContext, link: FolderLink, itemId: string) {
  const viewer = await viewerFiles(context.db, context.auth, context.actor);
  if (viewer.status !== 'ok') {
    return false;
  }
  const root = await viewer.client.myRoot();
  const copy = await viewer.client.getItem(root.driveId, itemId);
  runCommand(context.db, context.actor, {
    command: 'recordFolder.copyFinish',
    idempotencyKey: randomUUID(),
    input: {
      id: link.id,
      driveId: copy.driveId,
      itemId: copy.id,
      name: copy.name,
      webUrl: copy.webUrl,
    },
    expectedVersion: link.version,
  });
  return true;
}

type Pending = { monitor_url: string };

/** Asks Microsoft how the copy is going, once per page load, and finishes it when it is done. */
async function pollCopy(context: RouteContext, link: FolderLink, pending: Pending, holder: string) {
  const viewer = await viewerFiles(context.db, context.auth, context.actor);
  if (viewer.status !== 'ok') {
    return html`<p>Reconnect Outlook to finish copying the folder.</p>`;
  }
  const status = await copyStatus(viewer.client, pending.monitor_url);
  if (status.state === 'done' && (await finishCopy(context, link, status.itemId))) {
    return html`<p class="notice" role="status">
      The folder is now in your OneDrive and the deal uses it. The original stays in ${holder}'s
      OneDrive.
    </p>`;
  }
  if (status.state === 'failed') {
    return null;
  }
  return html`<p class="notice" role="status">
    Copying the folder to your OneDrive. Reload this page in a minute.
  </p>`;
}

const shareAction = (dealId: string) => dealPath(dealId, '/files/share-folder');

/** Who the folder was shared with, or the button for those allowed to share it. */
function shareStrip(context: RouteContext, link: FolderLink, dealId: string, ownerName: string) {
  const shared = context.db
    .prepare(
      `SELECT ${SIGHT_CHECKED} 1 FROM folder_shares WHERE record_folder_id = ?
       AND shared_with_user_id = (SELECT owner_id FROM deals WHERE id = ?)`,
    )
    .get(link.id, dealId);
  if (shared) {
    return html`<p>Shared with ${ownerName}.</p>`;
  }
  try {
    requireShareTarget(context.db, context.actor, link.id);
  } catch {
    return '';
  }
  return postForm(shareAction(dealId), `Share folder with ${ownerName}`, []);
}

/**
 * The hand-off strip for a deal whose folder lives in a previous owner's OneDrive. Everyone sees
 * where the folder lives; the deal's new owner can copy it, and a copy under way is checked here.
 */
export async function handoffStrip(
  context: RouteContext,
  link: FolderLink,
  dealId: string,
): Promise<SafeHtml | ''> {
  const { owner, holder, ownerName } = names(context, link, dealId);
  if (!owner || owner === link.owner_user_id) {
    return '';
  }
  const where = html`<p>Folder lives in ${holder}'s OneDrive.</p>
    ${shareStrip(context, link, dealId, ownerName)}`;
  if (owner !== context.actor.id || context.actor.role === 'analyst') {
    return where;
  }
  const pending = context.db
    .prepare(
      `SELECT ${SIGHT_CHECKED} monitor_url FROM folder_copies WHERE record_folder_id = ? AND requested_by = ?`,
    )
    .get(link.id, context.actor.id) as Pending | undefined;
  const progress = pending ? await pollCopy(context, link, pending, holder) : null;
  if (progress) {
    return progress;
  }
  const failed = pending ? html`<p>The last copy did not finish.</p>` : '';
  const label = pending ? 'Try copying again' : 'Copy folder to my OneDrive';
  return html`${where}${failed}${postForm(copyAction(dealId), label, [])}`;
}

/** Gives the deal's new owner edit access to the folder, with the sharer's own token. */
async function shareFolderRoute(context: RouteContext) {
  requireEnabled(context);
  const dealId = context.params.id ?? '';
  const link = viewerFolder(context, 'deal', dealId);
  if (!link) {
    throw new AppError(404, 'No folder is linked');
  }
  const { newOwner } = requireShareTarget(context.db, context.actor, link.id);
  const form = await readForm(context);
  const client = await requireClient(context);
  await plainly(() =>
    inviteEditor(client, { driveId: link.drive_id, id: link.item_id }, newOwner.email),
  ).catch((error: unknown) => {
    if (error instanceof AppError && error.message === 'No access in OneDrive') {
      throw new AppError(400, `You cannot share ${link.name} from your OneDrive account.`);
    }
    throw error;
  });
  runCommand(context.db, context.actor, {
    command: 'recordFolder.share',
    idempotencyKey: form.get('idempotencyKey') ?? '',
    input: { id: link.id },
  });
  return redirect(`${dealPath(dealId)}#files`);
}

async function copyRoute(context: RouteContext) {
  requireEnabled(context);
  const dealId = context.params.id ?? '';
  const link = viewerFolder(context, 'deal', dealId);
  if (!link) {
    throw new AppError(404, 'No folder is linked');
  }
  requireHandOff(context.db, context.actor.id, link.id);
  const form = await readForm(context);
  const client = await requireClient(context);
  const monitor = await plainly(async () => {
    const into = await ensureFolderPath(client, parentPath());
    return startCopy(
      client,
      { driveId: link.drive_id, id: link.item_id },
      into,
      safeName(link.name),
    );
  }).catch((error: unknown) => {
    if (error instanceof AppError && error.message === 'No access in OneDrive') {
      throw new AppError(
        400,
        `You cannot open ${link.name} yet. Ask the previous owner to share it with you in OneDrive.`,
      );
    }
    throw error;
  });
  runCommand(context.db, context.actor, {
    command: 'recordFolder.copyStart',
    idempotencyKey: form.get('idempotencyKey') ?? '',
    input: { id: link.id, monitorUrl: monitor },
  });
  return redirect(`${dealPath(dealId)}#files`);
}

export const handoffRoutes: Route[] = [
  { method: 'POST', pattern: '/deals/:id/files/copy', access: 'writer', handler: copyRoute },
  {
    method: 'POST',
    pattern: '/deals/:id/files/share-folder',
    access: 'writer',
    handler: shareFolderRoute,
  },
];
