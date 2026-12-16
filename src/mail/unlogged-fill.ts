import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { runCommand } from '../commands/index.ts';
import { MAIL_ACTOR } from '../commands/mail.ts';
import { messageSchema } from '../commands/mail-sync.ts';
import type { StoredMessageInput } from '../commands/mail-sync.ts';
import { logError } from '../ops/log-error.ts';
import { accessTokenFor } from './access-token.ts';
import { firstDeltaUrl, readDelta } from './graph.ts';
import type { DeltaPage, GraphAuth } from './graph.ts';
import type { SyncDeps } from './sync-runner.ts';

function parsedMessages(page: DeltaPage): StoredMessageInput[] {
  return page.messages.flatMap((message) => {
    const parsed = messageSchema.safeParse(message);
    return parsed.success ? [parsed.data] : [];
  });
}

/**
 * Reads the banker's inbox again, over the same window a first sync reads, and puts each page
 * through `mail.fillUnlogged`, so turning the private list on shows recent senders at once. The
 * saved sync position is left alone, so the regular sync carries on where it was. Returns false,
 * after logging, when Outlook could not be read; the list then fills as new mail arrives.
 */
export async function fillUnloggedList(
  db: DatabaseSync,
  connectionId: string,
  deps: SyncDeps,
): Promise<boolean> {
  try {
    const renew = async () => (await accessTokenFor(db, connectionId, deps)).accessToken;
    const auth: GraphAuth = { fetch: deps.fetch, accessToken: await renew(), renew };
    const now = deps.clock?.() ?? new Date();
    await readDelta(auth, firstDeltaUrl('inbox', now), (page) => {
      runCommand(db, MAIL_ACTOR, {
        command: 'mail.fillUnlogged',
        idempotencyKey: randomUUID(),
        input: { connectionId, messages: parsedMessages(page), staffDomains: deps.staffDomains },
      });
    });
    return true;
  } catch (error) {
    logError('Filling the Not logged list failed', error);
    return false;
  }
}
