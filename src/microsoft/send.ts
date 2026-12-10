import type { DatabaseSync } from 'node:sqlite';
import type { Actor, AuthRuntime } from '../auth/actor.ts';
import type { Fetcher } from '../auth/jwks.ts';
import type { MailDeps } from '../mail/access-token.ts';
import {
  AccessTokenUnavailableError,
  ReconnectNeededError,
  ScopeNotGrantedError,
  accessTokenFor,
} from '../mail/access-token.ts';
import { SEND_SCOPE } from '../mail/consent.ts';
import { depsFor } from './viewer.ts';

const GRAPH = 'https://graph.microsoft.com/v1.0';
const TIMEOUT_MS = 30_000;

export type SendErrorKind = 'no-access' | 'busy' | 'failed';

const MESSAGES: Record<SendErrorKind, string> = {
  'no-access':
    'Microsoft did not allow sending from your mailbox. Reconnect Outlook and try again.',
  busy: 'Outlook is busy. Nothing was sent. Try again in a minute.',
  failed: 'Outlook could not send this message. Nothing was sent.',
};

/** A sending problem in plain words; it never carries Graph's own text, an id or a token. */
export class SendError extends Error {
  readonly kind: SendErrorKind;

  constructor(kind: SendErrorKind) {
    super(MESSAGES[kind]);
    this.name = 'SendError';
    this.kind = kind;
  }
}

export type OutgoingMail = { subject: string; htmlBody: string; to: string[]; cc: string[] };
export type MailSender = { send: (mail: OutgoingMail) => Promise<{ internetMessageId: string }> };

function kindOf(status: number): SendErrorKind {
  if (status === 401 || status === 403) {
    return 'no-access';
  }
  return status === 429 || status === 503 ? 'busy' : 'failed';
}

function recipients(addresses: string[]) {
  return addresses.map((address) => ({ emailAddress: { address } }));
}

async function call(fetcher: Fetcher, token: string, path: string, init: RequestInit) {
  try {
    return await fetcher(`${GRAPH}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new SendError('failed');
  }
}

async function internetIdOf(fetcher: Fetcher, token: string, draft: Record<string, unknown>) {
  const given = draft.internetMessageId;
  if (typeof given === 'string' && given) {
    return given;
  }
  const again = await call(
    fetcher,
    token,
    `/me/messages/${encodeURIComponent(String(draft.id))}?$select=internetMessageId`,
    { method: 'GET' },
  );
  const body = (await again.json().catch(() => ({}))) as Record<string, unknown>;
  if (!again.ok || typeof body.internetMessageId !== 'string' || !body.internetMessageId) {
    throw new SendError('failed');
  }
  return body.internetMessageId;
}

/** Best effort: a draft that was made but not sent is removed so it does not linger in Drafts. */
async function discard(fetcher: Fetcher, token: string, id: string): Promise<void> {
  await call(fetcher, token, `/me/messages/${encodeURIComponent(id)}`, { method: 'DELETE' }).catch(
    () => undefined,
  );
}

/** Creates the message in the banker's mailbox, then sends it; returns the id Sent Items will carry. */
export function mailSender(fetcher: Fetcher, token: string): MailSender {
  return {
    send: async (mail) => {
      const created = await call(fetcher, token, '/me/messages', {
        method: 'POST',
        body: JSON.stringify({
          subject: mail.subject,
          body: { contentType: 'HTML', content: mail.htmlBody },
          toRecipients: recipients(mail.to),
          ccRecipients: recipients(mail.cc),
        }),
      });
      const draft = (await created.json().catch(() => ({}))) as Record<string, unknown>;
      if (!created.ok || typeof draft.id !== 'string') {
        throw new SendError(kindOf(created.status));
      }
      const draftId = draft.id;
      try {
        const internetMessageId = await internetIdOf(fetcher, token, draft);
        const sent = await call(
          fetcher,
          token,
          `/me/messages/${encodeURIComponent(draftId)}/send`,
          {
            method: 'POST',
          },
        );
        if (sent.status !== 202) {
          throw new SendError(kindOf(sent.status));
        }
        return { internetMessageId };
      } catch (error) {
        await discard(fetcher, token, draftId);
        throw error;
      }
    },
  };
}

export type ViewerSender =
  { status: 'ok'; sender: MailSender } | { status: 'not-connected' | 'reconnect' | 'unavailable' };

/** A sender for one user's own mailbox. A connection without Mail.Send answers `reconnect`; mail keeps running. */
export async function userSender(
  db: DatabaseSync,
  deps: MailDeps | null,
  userId: string,
): Promise<ViewerSender> {
  const connection = db
    .prepare(
      "SELECT id, status FROM mail_connections WHERE user_id = ? AND status <> 'disconnected'",
    )
    .get(userId) as { id: string; status: string } | undefined;
  if (!connection || !deps) {
    return { status: 'not-connected' };
  }
  if (connection.status !== 'active') {
    return { status: 'reconnect' };
  }
  try {
    const token = await accessTokenFor(db, connection.id, deps, {
      scope: `${SEND_SCOPE} offline_access`,
      pauseOnReauth: false,
    });
    return { status: 'ok', sender: mailSender(deps.fetch, token.accessToken) };
  } catch (error) {
    if (error instanceof ScopeNotGrantedError || error instanceof ReconnectNeededError) {
      return { status: 'reconnect' };
    }
    if (error instanceof AccessTokenUnavailableError) {
      return { status: 'unavailable' };
    }
    throw error;
  }
}

/** A sender for the signed-in person's own mailbox. */
export function viewerSender(
  db: DatabaseSync,
  auth: AuthRuntime,
  actor: Actor,
): Promise<ViewerSender> {
  return userSender(db, depsFor(auth), actor.id);
}

export const SENDER_MESSAGES: Record<string, string> = {
  'not-connected': 'Connect Outlook to send email',
  reconnect: 'Reconnect Outlook to turn on sending',
  unavailable: 'Outlook could not be reached. Try again in a minute.',
};
