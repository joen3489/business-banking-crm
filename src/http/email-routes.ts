import { visibleSql } from '../auth/scope.ts';
import { sightOf } from '../auth/sight.ts';
import { runCommand } from '../commands/index.ts';
import { SENSITIVE_SEND_MESSAGE } from '../commands/email-log.ts';
import { configuredToday } from '../dates.ts';
import { leftoverFields } from '../domain/email-merge.ts';
import { AppError } from '../errors.ts';
import { sendEnabled } from '../mail/consent.ts';
import {
  parseAddresses,
  refuseDoNotEmail,
  requireKnownRecipients,
  unknownCc,
} from '../mail/recipients.ts';
import { sensitiveReason } from '../domain/sensitive.ts';
import { SENDER_MESSAGES, SendError, viewerSender } from '../microsoft/send.ts';
import { isShareableLink } from '../microsoft/trusted-urls.ts';
import { companyPrimaryContact, contactAddresses, loadComposeContext } from './email-data.ts';
import type { ComposeContext, ComposeObject } from './email-data.ts';
import { composeFiles } from './email-files.ts';
import { addCcContacts, shareWithRecipients } from './email-share.ts';
import { composeLibrary } from './library-data.ts';
import { bodyToHtml } from './email-html.ts';
import { composeState, usableTemplates } from './email-state.ts';
import { page, readForm, redirect } from './forms.ts';
import { pageReturnTo, withSaved } from './return-to.ts';
import { html, layout } from './html.ts';
import { composeBlocked, composePage } from './pages/email-compose.ts';
import { companyPath, contactPath, dealPath } from './paths.ts';
import { submittedForm } from './form-state.ts';
import type { PanelExtras } from './pages/panels.ts';
import type { Route, RouteContext } from './router.ts';

const RECORDS = [
  { object: 'contact', prefix: '/contacts', label: 'Contacts', path: contactPath },
  { object: 'company', prefix: '/companies', label: 'Companies', path: companyPath },
  { object: 'deal', prefix: '/deals', label: 'Deals', path: dealPath },
] as const;

export const composePath = (object: ComposeObject, id: string): string =>
  `${RECORDS.find((entry) => entry.object === object)!.prefix}/${encodeURIComponent(id)}/email`;

/** The Email button for a record page; empty when sending is off or the viewer cannot write. */
export function emailExtras(context: RouteContext, object: ComposeObject, id: string): PanelExtras {
  if (!sendEnabled(context.auth) || context.actor.role === 'analyst') {
    return {};
  }
  const href = composePath(object, id);
  return {
    email: html`<a class="button secondary small" href="${href}">Email</a>`,
    sequencesOn: true,
  };
}

type Target = { context: ComposeContext; action: string; back: { label: string; href: string } };

type Resolve = (context: RouteContext) => Target;

function recordTarget(object: ComposeObject): Resolve {
  const record = RECORDS.find((entry) => entry.object === object)!;
  return (context) => {
    const id = context.params.id ?? '';
    const compose = loadComposeContext(context.db, object, id, sightOf(context.db, context.actor));
    return {
      context: compose,
      action: composePath(object, id),
      back: { label: record.label, href: record.prefix },
    };
  };
}

/** A prospect list entry: the email starts from its contact or its company. */
function entryTarget(context: RouteContext): Target {
  const listId = context.params.id ?? '';
  const sight = sightOf(context.db, context.actor);
  const entry = context.db
    .prepare(
      `SELECT e.contact_id, e.company_id FROM prospect_entries e
       WHERE e.id = ? AND e.list_id = ? AND ${visibleSql(sight, 'prospect_entries', 'e')}`,
    )
    .get(context.params.entry ?? '', listId) as
    { contact_id: string | null; company_id: string | null } | undefined;
  if (!entry) {
    throw new AppError(404, 'Not found');
  }
  const object = entry.contact_id ? 'contact' : 'company';
  const recordId = entry.contact_id ?? entry.company_id!;
  const loaded = loadComposeContext(context.db, object, recordId, sight);
  const compose = entry.contact_id
    ? loaded
    : { ...loaded, defaultContactId: companyPrimaryContact(context.db, recordId) };
  const base = `/prospecting/${encodeURIComponent(listId)}`;
  return {
    context: compose,
    action: `${base}/entries/${encodeURIComponent(context.params.entry ?? '')}/email`,
    back: { label: 'Prospecting list', href: base },
  };
}

function requireSending(context: RouteContext): void {
  if (!sendEnabled(context.auth)) {
    throw new AppError(404, 'Sending email is not turned on.');
  }
}

/** A link the share page handed over (`?insertName=...&insertUrl=...`), https only. */
function insertedLink(context: RouteContext): { name: string; webUrl: string } | undefined {
  const webUrl = context.url.searchParams.get('insertUrl') ?? '';
  const name = (context.url.searchParams.get('insertName') ?? '').slice(0, 200);
  return isShareableLink(webUrl) && name ? { name, webUrl } : undefined;
}

/** "Email the outstanding items" from a deal's document requests: a draft the banker reviews. */
const REQUESTS_OPENING = {
  subject: 'Documents still needed for {{deal.name}}',
  body: [
    'Hello {{contact.first_name}},',
    '',
    'To keep {{deal.name}} moving, we still need the following:',
    '',
    '{{deal.outstanding_items}}',
    '',
    'Reply to this email with any questions.',
    '',
    'Thank you,',
    '{{banker.name}}',
  ].join('\n'),
};

function openingDraft(context: RouteContext, compose: ComposeContext) {
  const asked = context.url.searchParams.get('prefill') === 'requests';
  return asked && compose.object === 'deal' ? REQUESTS_OPENING : undefined;
}

async function composeRoute(context: RouteContext, target: Target) {
  requireSending(context);
  const sender = await viewerSender(context.db, context.auth, context.actor);
  if (sender.status !== 'ok') {
    return page(
      layout(
        'New email',
        composeBlocked(target, SENDER_MESSAGES[sender.status] ?? 'Sending is not available'),
      ),
    );
  }
  const { db, actor } = context;
  const { files, note } = await composeFiles(context, target.context);
  const values = submittedForm(target.action)?.values;
  const library = await composeLibrary(context);
  const insert = insertedLink(context);
  const opening = openingDraft(context, target.context);
  const state = composeState({
    db,
    actor,
    context: target.context,
    today: configuredToday(),
    values,
    files,
    library: library.files,
    insert,
    opening,
  });
  const view = {
    ...target,
    state,
    templates: usableTemplates(db, actor),
    addresses: contactAddresses(db, target.context.contactIds),
    files,
    filesNote: note || library.note,
    library: library.files,
    staffDomains: context.auth.staffDomains ?? [],
    unknownCc: unknownCc(db, parseAddresses(state.cc)),
  };
  return page(layout('New email', composePage(view)));
}

type Draft = { to: string[]; cc: string[]; subject: string; body: string };

/** Every refusal that needs no call to Microsoft. */
function checkDraft(context: RouteContext, draft: Draft, ccAllowed: boolean): void {
  if (!draft.subject.trim() || !draft.body.trim()) {
    throw new AppError(400, 'Give the email a subject and a message');
  }
  if (sensitiveReason(`${draft.subject}\n${draft.body}`)) {
    throw new AppError(400, SENSITIVE_SEND_MESSAGE);
  }
  const left = leftoverFields(`${draft.subject}\n${draft.body}`);
  if (left.length > 0) {
    throw new AppError(
      400,
      `Fill in or remove ${left.map((field) => `{{${field}}}`).join(', ')} before sending`,
    );
  }
  requireKnownRecipients(context.db, draft.to, ccAllowed ? [] : draft.cc);
  refuseDoNotEmail(context.db, [...draft.to, ...draft.cc]);
}

function alreadySent(context: RouteContext, key: string): boolean {
  return (
    key !== '' &&
    context.db
      .prepare('SELECT 1 FROM receipts WHERE actor_id = ? AND idempotency_key = ?')
      .get(context.actor.id, key) !== undefined
  );
}

function draftOf(form: URLSearchParams): Draft {
  return {
    to: parseAddresses(form.get('to') ?? ''),
    cc: parseAddresses(form.get('cc') ?? ''),
    subject: (form.get('subject') ?? '').trim(),
    body: (form.get('body') ?? '').replace(/\r\n?/g, '\n'),
  };
}

async function sendRoute(context: RouteContext, target: Target) {
  requireSending(context);
  const form = await readForm(context);
  if (form.has('_share')) {
    return shareWithRecipients(context, target, form);
  }
  const key = form.get('idempotencyKey') ?? '';
  const asked = pageReturnTo(form);
  const done = redirect(asked ? withSaved(asked, 'log') : recordHref(target));
  if (alreadySent(context, key)) {
    return done;
  }
  const draft = draftOf(form);
  const addCc = form.has('addCcContacts');
  checkDraft(context, draft, addCc);
  const viewer = await viewerSender(context.db, context.auth, context.actor);
  if (viewer.status !== 'ok') {
    throw new AppError(400, SENDER_MESSAGES[viewer.status] ?? 'Sending is not available');
  }
  if (addCc) {
    addCcContacts(context, target.context, draft);
  }
  const mail = { ...draft, htmlBody: bodyToHtml(draft.body) };
  const sent = await viewer.sender.send(mail).catch((error: unknown) => {
    throw error instanceof SendError ? new AppError(400, error.message) : error;
  });
  logSent(context, target, draft, sent.internetMessageId, key);
  return done;
}

function recordHref(target: Target): string {
  const { object, recordId } = target.context;
  const record = RECORDS.find((entry) => entry.object === object)!;
  return record.path(recordId);
}

/** The message has gone. If logging fails, the sync of Sent Items logs it later, so the banker is not told it failed. */
function logSent(context: RouteContext, target: Target, draft: Draft, id: string, key: string) {
  try {
    runCommand(context.db, context.actor, {
      command: 'email.logSent',
      idempotencyKey: key || crypto.randomUUID(),
      input: {
        object: target.context.object,
        recordId: target.context.recordId,
        ...draft,
        internetMessageId: id,
      },
    });
  } catch (error) {
    console.error('Sent email was not logged at once', error instanceof Error ? error.message : '');
  }
}

function pair(path: string, resolve: Resolve): Route[] {
  return [
    {
      method: 'GET',
      pattern: path,
      access: 'writer',
      handler: (context) => composeRoute(context, resolve(context)),
    },
    {
      method: 'POST',
      pattern: path,
      access: 'writer',
      handler: (context) => sendRoute(context, resolve(context)),
    },
  ];
}

export const emailRoutes: Route[] = [
  ...RECORDS.flatMap((record) => pair(`${record.prefix}/:id/email`, recordTarget(record.object))),
  ...pair('/prospecting/:id/entries/:entry/email', entryTarget),
];
