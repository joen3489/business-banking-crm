import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import type { TemplateRow } from '../commands/email-templates.ts';
import { MERGE_FIELDS, fillMergeFields, leftoverFields } from '../domain/email-merge.ts';
import type { MergeValues } from '../domain/email-merge.ts';
import { doNotEmailNames, doNotEmailSentence, parseAddresses } from '../mail/recipients.ts';
import { contactAddresses, contactOfAddress, mergeValues } from './email-data.ts';
import type { ComposeContext } from './email-data.ts';

/** A file in the record's OneDrive folder that can be added to the body as a link. */
export type FileChoice = { id: string; label: string; name: string; webUrl: string };

export type ComposeState = {
  to: string;
  cc: string;
  subject: string;
  body: string;
  templateId: string;
  fileId: string;
  libraryId: string;
  warnings: string[];
};

/** The templates this banker may use: every shared one and their own, not archived. */
export function usableTemplates(db: DatabaseSync, actor: Actor): TemplateRow[] {
  return db
    .prepare(
      `SELECT * FROM email_templates
       WHERE archived_at IS NULL AND (scope = 'shared' OR owner_user_id = ?)
       ORDER BY scope DESC, name COLLATE NOCASE`,
    )
    .all(actor.id) as TemplateRow[];
}

function defaultTo(db: DatabaseSync, context: ComposeContext): string {
  const id = context.defaultContactId;
  return id ? (contactAddresses(db, [id])[0]?.address ?? '') : '';
}

function warningFor(field: string, context: ComposeContext): string {
  if (!(MERGE_FIELDS as readonly string[]).includes(field)) {
    return `{{${field}}} is not a merge field. Fix or remove it before sending.`;
  }
  const where = field.startsWith('deal.')
    ? 'there is no single open deal on this email'
    : 'this email has no value for it';
  return `{{${field}}} is blank because ${where}. Fill it in or remove it before sending (${context.label}).`;
}

/** What the page warns about: every merge field still in the subject or body, once each. */
export function mergeWarnings(subject: string, body: string, context: ComposeContext): string[] {
  return leftoverFields(`${subject}\n${body}`).map((field) => warningFor(field, context));
}

function applyTemplate(
  template: TemplateRow,
  values: MergeValues,
): { subject: string; body: string } {
  return {
    subject: fillMergeFields(template.subject, values).text,
    body: fillMergeFields(template.body, values).text,
  };
}

/** Compose warns, before Send, about any recipient marked Do not email; the send is refused too. */
function doNotEmailWarning(db: DatabaseSync, state: ComposeState): string[] {
  const names = doNotEmailNames(db, parseAddresses(`${state.to},${state.cc}`));
  return names.length > 0 ? [doNotEmailSentence(names)] : [];
}

type Inputs = {
  db: DatabaseSync;
  actor: Actor;
  context: ComposeContext;
  today: string;
  values: URLSearchParams | undefined;
  files: FileChoice[];
  library: FileChoice[];
  /** A link to start the body with on the first visit (a share link from the files panel). */
  insert?: { name: string; webUrl: string };
  /** A subject and body to start with on the first visit, merge fields not yet filled. */
  opening?: { subject: string; body: string };
};

function field(values: URLSearchParams | undefined, name: string): string {
  return values?.get(name) ?? '';
}

/** The link a button or a share page asks to put in the body, if any. */
function pickedLink(inputs: Inputs, state: ComposeState, action: string | null | undefined) {
  if (action === 'file') {
    return inputs.files.find((choice) => choice.id === state.fileId);
  }
  if (action === 'library') {
    return inputs.library.find((choice) => choice.id === state.libraryId);
  }
  return inputs.values && action !== 'insert' ? undefined : inputs.insert;
}

/** A prefilled draft (outstanding documents) never starts addressed to a Do not email contact. */
function openingTo(db: DatabaseSync, context: ComposeContext, prefilled: boolean): string {
  const to = defaultTo(db, context);
  return prefilled && to && doNotEmailNames(db, [to]).length > 0 ? '' : to;
}

/**
 * The fields to draw. The first visit starts with the contact's address; a failed send keeps what
 * was typed; "Apply template" and "Insert link" (a GET carrying the typed values) change only the
 * parts they name.
 */
export function composeState(inputs: Inputs): ComposeState {
  const { db, actor, context, values } = inputs;
  const to = values ? field(values, 'to') : openingTo(db, context, inputs.opening !== undefined);
  const state: ComposeState = {
    to,
    cc: field(values, 'cc'),
    subject: field(values, 'subject'),
    body: field(values, 'body'),
    templateId: field(values, 'template'),
    fileId: field(values, 'file'),
    libraryId: field(values, 'library'),
    warnings: [],
  };
  if (!values && inputs.opening) {
    const merged = mergeValues(db, context, actor, null, inputs.today);
    state.subject = fillMergeFields(inputs.opening.subject, merged).text;
    state.body = fillMergeFields(inputs.opening.body, merged).text;
  }
  const action = values?.get('_find');
  const template = usableTemplates(db, actor).find((row) => row.id === state.templateId);
  if (action === 'template' && template) {
    const first = parseAddresses(to)[0];
    const contactId = first ? contactOfAddress(db, first, context.contactIds) : null;
    const merged = mergeValues(db, context, actor, contactId, inputs.today);
    Object.assign(state, applyTemplate(template, merged));
  }
  const picked = pickedLink(inputs, state, action);
  if (picked) {
    state.body = `${state.body.trimEnd()}${state.body.trim() ? '\n\n' : ''}${picked.name}: ${picked.webUrl}\n`;
  }
  state.warnings = [
    ...doNotEmailWarning(db, state),
    ...mergeWarnings(state.subject, state.body, context),
  ];
  return state;
}
