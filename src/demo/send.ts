/**
 * The demo's Graph sending endpoints: create a message, send it, discard a draft. A sent message
 * goes to the sender's demo Sent Items, where the next demo mail sync finds it, so the same
 * de-duplication as the real mailbox is exercised. Nothing leaves the process.
 */
import { GRAPH_ROOT } from '../mail/graph.ts';
import { ACCESS_PREFIX } from './graph.ts';

type Recipient = { emailAddress: { address: string; name?: string } };

type Draft = {
  id: string;
  internetMessageId: string;
  subject: string;
  html: string;
  to: Recipient[];
  cc: Recipient[];
};

export type SentMessage = Draft & { sentGraphId: string; sentAt: string };

const MESSAGE_PATH = /^\/me\/messages(?:\/([^/?]+))?(\/send)?(?:\?.*)?$/;

function mailboxOf(headers: Headers): string | null {
  const bearer = headers.get('authorization')?.replace(/^Bearer /, '') ?? '';
  return bearer.startsWith(ACCESS_PREFIX) ? bearer.slice(ACCESS_PREFIX.length) : null;
}

function recipientsOf(value: unknown): Recipient[] {
  return Array.isArray(value) ? (value as Recipient[]) : [];
}

export class DemoSend {
  private drafts = new Map<string, Draft>();
  private sent = new Map<string, SentMessage[]>();
  private counter = 0;

  /** The messages a mailbox has sent through the demo, oldest first. */
  sentFor(mailbox: string): SentMessage[] {
    return this.sent.get(mailbox) ?? [];
  }

  private create(mailbox: string, init: RequestInit | undefined): Response {
    const input = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    this.counter += 1;
    const id = `demo-draft-${this.counter}`;
    const draft: Draft = {
      id,
      internetMessageId: `<demo-outgoing-${this.counter}@mail.cu-demo.test>`,
      subject: String(input.subject ?? ''),
      html: String((input.body as { content?: unknown } | undefined)?.content ?? ''),
      to: recipientsOf(input.toRecipients),
      cc: recipientsOf(input.ccRecipients),
    };
    this.drafts.set(`${mailbox}:${id}`, draft);
    return Response.json(
      { id, internetMessageId: draft.internetMessageId, isDraft: true },
      { status: 201 },
    );
  }

  private send(mailbox: string, id: string, now: Date): Response {
    const draft = this.drafts.get(`${mailbox}:${id}`);
    if (!draft) {
      return new Response('', { status: 404 });
    }
    this.drafts.delete(`${mailbox}:${id}`);
    const list = this.sent.get(mailbox) ?? [];
    const sentGraphId = `demo-sent-${mailbox}-${list.length}`;
    this.sent.set(mailbox, [...list, { ...draft, sentGraphId, sentAt: now.toISOString() }]);
    return new Response('', { status: 202 });
  }

  private act(
    request: { mailbox: string; method: string; id: string; sending: boolean },
    init: RequestInit | undefined,
    now: Date,
  ) {
    const { mailbox, method, id, sending } = request;
    if (method === 'POST') {
      return id ? (sending ? this.send(mailbox, id, now) : null) : this.create(mailbox, init);
    }
    if (method === 'DELETE') {
      this.drafts.delete(`${mailbox}:${id}`);
      return new Response('', { status: 204 });
    }
    const draft = this.drafts.get(`${mailbox}:${id}`);
    return draft ? Response.json({ id, internetMessageId: draft.internetMessageId }) : null;
  }

  /** One entry of the demo Microsoft's handlers. */
  respond = (url: string, init: RequestInit | undefined, now: Date): Response | null => {
    const match = url.startsWith(GRAPH_ROOT)
      ? MESSAGE_PATH.exec(url.slice(GRAPH_ROOT.length))
      : null;
    const mailbox = mailboxOf(new Headers(init?.headers));
    if (!match) {
      return null;
    }
    if (!mailbox) {
      return new Response('Unauthorized', { status: 401 });
    }
    const id = decodeURIComponent(match[1] ?? '');
    const method = (init?.method ?? 'GET').toUpperCase();
    return this.act({ mailbox, method, id, sending: Boolean(match[2]) }, init, now);
  };
}
