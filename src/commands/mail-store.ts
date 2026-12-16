import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { homeUnitOf } from '../auth/sight.ts';
import { emailDomain } from '../domain/normalize.ts';
import {
  currentCompanies,
  isExcluded,
  loadExclusions,
  mailboxSight,
  matchContacts,
  onlyOpenDeal,
  outsideAddresses,
} from '../mail/match.ts';
import type { Exclusions } from '../mail/match.ts';
import { sensitiveReason } from '../domain/sensitive.ts';
import { classifyInbound, findBouncedSend } from '../sequences/inbound.ts';
import { recordBounce } from './mail-inbound.ts';
import { insertActivity, linkActivity } from './activity-store.ts';
import type { LinkKey } from './activity-store.ts';
import type { AuditEntry } from './gateway.ts';
import type { StoredMessageInput } from './mail-sync.ts';
import { keepForList } from './mail-unlogged.ts';
import { updateRow } from './shared.ts';

export type SkipReason =
  | 'draft'
  | 'invitation'
  | 'private'
  | 'excluded'
  | 'sensitive'
  | 'no_contact'
  | 'internal_only'
  | 'malformed'
  | 'bounce';

export const PRIVATE_CATEGORY = 'crm private';
const EXCERPT_CHARS = 20_000;
const PRIVATE_REASON = 'Marked CRM private in Outlook';

export type StoreContext = {
  db: DatabaseSync;
  actor: Actor;
  now: string;
  connectionId: string;
  userId: string;
  mailbox: string;
  folder: 'inbox' | 'sentitems';
  staffDomains: string[];
};

/** What linking an activity to its contacts needs: shared with calendar sync. */
export type LinkContext = Pick<StoreContext, 'db' | 'actor' | 'now' | 'userId'> & {
  related: AuditEntry[];
};

export type PageState = StoreContext & {
  ownDomains: Set<string>;
  exclusions: Exclusions;
  related: AuditEntry[];
};

export type PageResult = {
  stored: number;
  skipped: Partial<Record<SkipReason, number>>;
  related: AuditEntry[];
};

/** Counts a skipped message by reason and day. Nothing about the message itself is kept. */
function countSkip(context: StoreContext, reason: SkipReason): void {
  context.db
    .prepare(
      `INSERT INTO mail_skip_counts (connection_id, day, reason, count) VALUES (?, ?, ?, 1)
       ON CONFLICT (connection_id, day, reason) DO UPDATE SET count = count + 1`,
    )
    .run(context.connectionId, context.now.slice(0, 10), reason);
}

/** Only an active connection may store mail or a position; a disconnect or pause stops it. */
export function isActiveConnection(db: DatabaseSync, connectionId: string): boolean {
  const row = db
    .prepare("SELECT 1 AS found FROM mail_connections WHERE id = ? AND status = 'active'")
    .get(connectionId);
  return row !== undefined;
}

export type Position = {
  connectionId: string;
  folder: string;
  deltaLink: string | null;
  nextLink: string | null;
};

/**
 * Saves the folder's delta link (the end of a delta query) or, with no delta link, the next link a
 * stopped backfill resumes from. Writes nothing, and returns false, unless the connection is active,
 * so a deleted cursor is never recreated.
 */
export function saveCursor(db: DatabaseSync, position: Position, now: string): boolean {
  const { connectionId, folder, deltaLink, nextLink } = position;
  if (!deltaLink && !nextLink) {
    return isActiveConnection(db, connectionId);
  }
  const result = db
    .prepare(
      `INSERT INTO mail_cursors (connection_id, folder, delta_link, next_link, updated_at)
       SELECT ?, ?, ?, ?, ? WHERE EXISTS
         (SELECT 1 FROM mail_connections WHERE id = ? AND status = 'active')
       ON CONFLICT (connection_id, folder) DO UPDATE SET
         delta_link = COALESCE(excluded.delta_link, mail_cursors.delta_link),
         next_link = excluded.next_link, updated_at = excluded.updated_at`,
    )
    .run(connectionId, folder, deltaLink, deltaLink ? null : nextLink, now, connectionId);
  return result.changes === 1;
}

function isPrivate(message: StoredMessageInput): boolean {
  return message.categories.some((category) => category.trim().toLowerCase() === PRIVATE_CATEGORY);
}

type Logged = { id: string; version: number; hidden_at: string | null };

/** The activity of a message this mailbox, or any mailbox, already logged. */
function loggedActivity(state: PageState, message: StoredMessageInput): Logged | undefined {
  return state.db
    .prepare(
      `SELECT a.id, a.version, a.hidden_at FROM activities a
       WHERE a.mail_message_id IN (
         SELECT message_id FROM mail_sightings WHERE connection_id = ? AND graph_id = ?
         UNION
         SELECT id FROM mail_messages WHERE internet_message_id = ?)`,
    )
    .get(state.connectionId, message.graphId, message.internetMessageId) as Logged | undefined;
}

/** A message that became CRM private after it was logged hides its activity; the row stays. */
function hideLogged(state: PageState, message: StoredMessageInput): void {
  const logged = loggedActivity(state, message);
  if (!logged || logged.hidden_at) {
    return;
  }
  updateRow(state.db, 'activities', logged.id, state.now, {
    hidden_at: state.now,
    hidden_by: state.actor.id,
    hidden_reason: PRIVATE_REASON,
  });
  state.related.push({
    recordType: 'activity',
    recordId: logged.id,
    before: { id: logged.id, version: logged.version, hidden_at: null },
    after: { id: logged.id, version: logged.version + 1, hidden_reason: PRIVATE_REASON },
  });
}

type Decision = { skip: SkipReason } | { contacts: string[]; auto: boolean };

/** Counted as skipped; the banker's private list may keep the sender and subject (never the text). */
function noContact(state: PageState, message: StoredMessageInput): Decision {
  keepForList(state, message);
  return { skip: 'no_contact' };
}

export function decide(state: PageState, message: StoredMessageInput): Decision {
  if (message.isDraft) {
    return { skip: 'draft' };
  }
  if (message.isInvitation) {
    return { skip: 'invitation' };
  }
  if (isPrivate(message)) {
    hideLogged(state, message);
    return { skip: 'private' };
  }
  const addresses = outsideAddresses(message, state.ownDomains);
  if (isExcluded(state.exclusions, addresses)) {
    return { skip: 'excluded' };
  }
  if (sensitiveReason(`${message.subject}\n${message.body}`)) {
    return { skip: 'sensitive' };
  }
  if (!addresses.length) {
    return { skip: 'internal_only' };
  }
  const contacts = matchContacts(state.db, addresses);
  return contacts.length
    ? { contacts, auto: state.folder === 'inbox' && classifyInbound(message) === 'auto_reply' }
    : noContact(state, message);
}

/** A non-delivery report in the inbox: never stored; it stops the sequence send it is about. */
function screenBounce(state: PageState, message: StoredMessageInput): Decision | null {
  const ordinary = message.isDraft || message.isInvitation || isPrivate(message);
  if (ordinary || state.folder !== 'inbox' || classifyInbound(message) !== 'bounce') {
    return null;
  }
  const hit = findBouncedSend(state.db, state.userId, message);
  if (hit) {
    recordBounce(state, hit);
  }
  return { skip: 'bounce' };
}

function existingMessageId(state: PageState, message: StoredMessageInput): string | undefined {
  const row = state.db
    .prepare(
      `SELECT message_id AS id FROM mail_sightings WHERE connection_id = ? AND graph_id = ?
       UNION
       SELECT id FROM mail_messages WHERE internet_message_id = ?`,
    )
    .get(state.connectionId, message.graphId, message.internetMessageId) as
    { id: string } | undefined;
  return row?.id;
}

function insertMessage(state: PageState, message: StoredMessageInput, auto = false): string {
  const { db } = state;
  const id = randomUUID();
  db.prepare(
    `INSERT INTO mail_messages
       (id, internet_message_id, conversation_id, sent_at, from_address, from_name, subject,
        body_text, created_at, auto_reply)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    message.internetMessageId,
    message.conversationId,
    message.sentAt,
    message.from?.address ?? '',
    message.from?.name ?? null,
    message.subject,
    auto ? '' : message.body,
    state.now,
    auto ? 1 : 0,
  );
  const recipient = db.prepare(
    'INSERT OR IGNORE INTO mail_recipients (message_id, address, name, role) VALUES (?, ?, ?, ?)',
  );
  for (const person of message.to) {
    recipient.run(id, person.address, person.name, 'to');
  }
  for (const person of message.cc) {
    recipient.run(id, person.address, person.name, 'cc');
  }
  state.related.push({
    recordType: 'mail_message',
    recordId: id,
    before: null,
    after: { id, conversation_id: message.conversationId, sent_at: message.sentAt },
  });
  return id;
}

function addLink(
  state: LinkContext,
  activityId: string,
  key: LinkKey,
  recordId: string | null,
): void {
  if (!recordId) {
    return;
  }
  const linkId = linkActivity(
    state.db,
    state.actor,
    state.now,
    activityId,
    key,
    recordId,
    'participant',
  );
  if (linkId) {
    state.related.push({
      recordType: 'activity_link',
      recordId: linkId,
      before: null,
      after: { id: linkId, activity_id: activityId, [key]: recordId },
    });
  }
}

/** Links a message's contacts, their companies and the one open deal the mailbox owner can see. */
export function linkContacts(state: LinkContext, activityId: string, contacts: string[]): void {
  const sight = mailboxSight(state.db, state.userId);
  for (const contactId of contacts) {
    addLink(state, activityId, 'contactId', contactId);
    for (const companyId of currentCompanies(state.db, contactId)) {
      addLink(state, activityId, 'companyId', companyId);
    }
    addLink(state, activityId, 'dealId', onlyOpenDeal(state.db, contactId, sight));
  }
}

/** An out-of-office reply is a timeline entry only: its text is not kept and it never counts as a reply. */
function newActivity(
  state: PageState,
  message: StoredMessageInput,
  contacts: string[],
  auto: boolean,
): string {
  const messageId = insertMessage(state, message, auto);
  const outbound = state.folder === 'sentitems';
  const activityId = insertActivity(state.db, state.actor, state.now, {
    kind: 'email',
    occurredAt: outbound ? message.sentAt : message.receivedAt,
    subject: auto ? 'Out of office reply' : message.subject,
    body: auto ? null : message.body.slice(0, EXCERPT_CHARS),
    direction: outbound ? 'outbound' : 'inbound',
    origin: 'outlook',
    linkSource: 'participant',
    mailMessageId: messageId,
    unitId: homeUnitOf(state.db, state.userId),
    targets: { contactId: contacts[0] },
  });
  state.related.push({
    recordType: 'activity',
    recordId: activityId,
    before: null,
    after: { id: activityId, kind: 'email', mail_message_id: messageId },
  });
  return messageId;
}

function unlinked(state: PageState, activityId: string, contacts: string[]): string[] {
  const linked = state.db
    .prepare(
      'SELECT contact_id FROM activity_links WHERE activity_id = ? AND contact_id IS NOT NULL',
    )
    .all(activityId) as { contact_id: string }[];
  const have = new Set(linked.map((row) => row.contact_id));
  return contacts.filter((contactId) => !have.has(contactId));
}

/** Stores a matched message once, however many mailboxes saw it; each mailbox adds its sighting. */
function storeMatched(
  state: PageState,
  message: StoredMessageInput,
  decision: { contacts: string[]; auto: boolean },
): boolean {
  const { contacts, auto } = decision;
  const existing = existingMessageId(state, message);
  const messageId = existing ?? newActivity(state, message, contacts, auto);
  state.db
    .prepare(
      `INSERT OR IGNORE INTO mail_sightings (connection_id, graph_id, folder, message_id, seen_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(state.connectionId, message.graphId, state.folder, messageId, state.now);
  const activity = state.db
    .prepare('SELECT id FROM activities WHERE mail_message_id = ?')
    .get(messageId) as { id: string } | undefined;
  if (activity) {
    // A later sighting only adds contacts the activity does not show yet: links staff removed from a
    // contact that is still linked (a deal, a company) stay removed.
    linkContacts(
      state,
      activity.id,
      existing === undefined ? contacts : unlinked(state, activity.id, contacts),
    );
  }
  return existing === undefined;
}

/** What deciding a page needs: the banker's own domains and exclusions. */
export function pageStateOf(context: StoreContext): PageState {
  const ownDomains = new Set([...context.staffDomains, emailDomain(context.mailbox)]);
  const exclusions = loadExclusions(context.db, context.userId);
  return { ...context, ownDomains, exclusions, related: [] };
}

/** Decides and stores each message of a page; skips are counted and nothing else kept. */
export function storePage(
  context: StoreContext,
  messages: StoredMessageInput[],
  malformed = 0,
): PageResult {
  const state = pageStateOf(context);
  const result: PageResult = { stored: 0, skipped: {}, related: state.related };
  for (let index = 0; index < malformed; index += 1) {
    countSkip(context, 'malformed');
    result.skipped.malformed = (result.skipped.malformed ?? 0) + 1;
  }
  for (const message of messages) {
    const decision = screenBounce(state, message) ?? decide(state, message);
    if ('skip' in decision) {
      countSkip(context, decision.skip);
      result.skipped[decision.skip] = (result.skipped[decision.skip] ?? 0) + 1;
    } else if (storeMatched(state, message, decision)) {
      result.stored += 1;
    }
  }
  return result;
}
