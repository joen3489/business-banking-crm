import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import type { TemplateRow } from '../commands/email-templates.ts';
import { MERGE_FIELDS, fillMergeFields, leftoverFields } from '../domain/email-merge.ts';
import type { MergeValues } from '../domain/email-merge.ts';
import { parseAddresses } from '../mail/recipients.ts';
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

type Inputs = {
  db: DatabaseSync;
  actor: Actor;
  context: ComposeContext;
  today: string;
  values: URLSearchParams | undefined;
  files: FileChoice[];
};

function field(values: URLSearchParams | undefined, name: string): string {
  return values?.get(name) ?? '';
}

/**
 * The fields to draw. The first visit starts with the contact's address; a failed send keeps what
 * was typed; "Apply template" and "Insert link" (a GET carrying the typed values) change only the
 * parts they name.
 */
export function composeState(inputs: Inputs): ComposeState {
  const { db, actor, context, values } = inputs;
  const to = values ? field(values, 'to') : defaultTo(db, context);
  const state: ComposeState = {
    to,
    cc: field(values, 'cc'),
    subject: field(values, 'subject'),
    body: field(values, 'body'),
    templateId: field(values, 'template'),
    fileId: field(values, 'file'),
    warnings: [],
  };
  const action = values?.get('_find');
  const template = usableTemplates(db, actor).find((row) => row.id === state.templateId);
  if (action === 'template' && template) {
    const first = parseAddresses(to)[0];
    const contactId = first ? contactOfAddress(db, first, context.contactIds) : null;
    const merged = mergeValues(db, context, actor, contactId, inputs.today);
    Object.assign(state, applyTemplate(template, merged));
  }
  const file = inputs.files.find((choice) => choice.id === state.fileId);
  if (action === 'file' && file) {
    state.body = `${state.body.trimEnd()}${state.body.trim() ? '\n\n' : ''}${file.name}: ${file.webUrl}\n`;
  }
  state.warnings = mergeWarnings(state.subject, state.body, context);
  return state;
}
