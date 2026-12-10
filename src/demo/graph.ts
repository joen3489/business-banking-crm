/**
 * The demo's Microsoft Graph mail endpoints: `/me` and the inbox and sent-items delta queries,
 * answered from the built-in mailboxes. Nothing leaves the process. Messages are dated from the
 * clock given, so the same day always gives the same mailbox.
 */
import { GRAPH_ROOT } from '../mail/graph.ts';
import { DEMO_MAILBOXES, counterpartAddress } from './mailboxes.ts';
import type { DemoMessage } from './mailboxes.ts';

export type Clock = () => Date;

/** The access token carries the mailbox it was issued for. */
export const ACCESS_PREFIX = 'demo-access:';

const DAY_MS = 86_400_000;

function mailboxOf(headers: Headers): string | null {
  const bearer = headers.get('authorization')?.replace(/^Bearer /, '') ?? '';
  return bearer.startsWith(ACCESS_PREFIX) ? bearer.slice(ACCESS_PREFIX.length) : null;
}

function sentAt(message: DemoMessage, now: Date): string {
  const day = new Date(now.getTime() - message.daysAgo * DAY_MS);
  day.setUTCHours(message.hour, 0, 0, 0);
  return day.toISOString().replace('.000Z', 'Z');
}

function person(address: string, name: string) {
  return { emailAddress: { address, name } };
}

function toGraphItem(mailbox: string, index: number, message: DemoMessage, now: Date) {
  const other = counterpartAddress(message);
  const owner = person(mailbox, mailbox.split('@')[0] ?? mailbox);
  const outside = person(other, other.split('@')[0] ?? other);
  const sent = message.folder === 'sentitems';
  const when = sentAt(message, now);
  const id = `demo-${mailbox}-${index}`;
  return {
    id,
    internetMessageId: `<${id}@mail.cu-demo.test>`,
    conversationId: `demo-thread-${mailbox}-${message.subject.replace(/^Re: /, '')}`,
    subject: message.subject,
    from: sent ? owner : outside,
    toRecipients: [sent ? outside : owner],
    ccRecipients: [],
    sentDateTime: when,
    receivedDateTime: when,
    body: { contentType: 'text', content: message.body },
    categories: [],
    isDraft: false,
  };
}

function deltaLink(folder: string): string {
  return `${GRAPH_ROOT}/me/mailFolders/${folder}/messages/delta?$deltatoken=demo`;
}

const FOLDER_URL = /\/me\/mailFolders\/(inbox|sentitems)\/messages\/delta/;

function deltaResponse(mailbox: string, url: string, now: Date): Response {
  const folder = FOLDER_URL.exec(url)?.[1] ?? 'inbox';
  const again = url.includes('$deltatoken=');
  const messages = DEMO_MAILBOXES.find((box) => box.mailbox === mailbox)?.messages ?? [];
  const value = again
    ? []
    : messages.flatMap((message, index) =>
        message.folder === folder ? [toGraphItem(mailbox, index, message, now)] : [],
      );
  return Response.json({ value, '@odata.deltaLink': deltaLink(folder) });
}

/** Answers a Graph URL, or null when it is not one the demo knows. */
export function demoGraphResponse(url: string, init: RequestInit | undefined, now: Date) {
  if (!url.startsWith(`${GRAPH_ROOT}/`)) {
    return null;
  }
  const mailbox = mailboxOf(new Headers(init?.headers));
  if (!mailbox) {
    return new Response('Unauthorized', { status: 401 });
  }
  if (url.startsWith(`${GRAPH_ROOT}/me?`) || url === `${GRAPH_ROOT}/me`) {
    return Response.json({ mail: mailbox, userPrincipalName: mailbox });
  }
  return FOLDER_URL.test(url)
    ? deltaResponse(mailbox, url, now)
    : new Response('', { status: 404 });
}
