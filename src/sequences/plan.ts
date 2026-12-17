import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { SIGHT_CHECKED, visibleSql } from '../auth/scope.ts';
import { SYSTEM_SIGHT } from '../auth/sight.ts';
import type { Sight } from '../auth/sight.ts';
import type { TemplateRow } from '../commands/email-templates.ts';
import { MERGE_FIELDS, fillMergeFields } from '../domain/email-merge.ts';
import type { MergeValues } from '../domain/email-merge.ts';
import { loadComposeContext, mergeValues } from '../http/email-data.ts';
import { isExcluded, loadExclusions } from '../mail/match.ts';
import type { StepRow } from './rules.ts';

export type MergedMessage = { subject: string; body: string; flagged: string[] };

type MergeContext = { contactId: string; dealId: string | null; companyId: string | null };

/** The template merged for one contact, as the sender. Unknown or empty fields stay in the text and are listed. */
export function mergeTemplate(
  db: DatabaseSync,
  template: Pick<TemplateRow, 'subject' | 'body'>,
  sender: Actor,
  at: MergeContext,
  today: string,
  sight: Sight = SYSTEM_SIGHT,
): MergedMessage {
  const base = loadComposeContext(db, 'contact', at.contactId, sight);
  const context = {
    ...base,
    dealId: at.dealId ?? base.dealId,
    companyId: at.companyId ?? base.companyId,
  };
  const values = mergeValues(db, context, sender, at.contactId, today);
  const subject = fillMergeFields(template.subject, values);
  const body = fillMergeFields(template.body, values);
  const flagged = [
    ...new Set([...subject.unknown, ...subject.missing, ...body.unknown, ...body.missing]),
  ];
  return { subject: subject.text, body: body.text, flagged };
}

export type SequenceStepTemplate = StepRow & { template: TemplateRow };

export function stepsWithTemplates(db: DatabaseSync, sequenceId: string): SequenceStepTemplate[] {
  const steps = db
    .prepare(
      `SELECT ${SIGHT_CHECKED} * FROM sequence_steps WHERE sequence_id = ? ORDER BY position`,
    )
    .all(sequenceId) as StepRow[];
  const lookup = db.prepare('SELECT * FROM email_templates WHERE id = ?');
  return steps.map((step) => ({ ...step, template: lookup.get(step.template_id) as TemplateRow }));
}

/** Every known field filled, so only unknown fields are reported. */
const FILLED = Object.fromEntries(MERGE_FIELDS.map((field) => [field, 'x'])) as MergeValues;

/** Why a sequence cannot take enrollments yet, or null: no steps, an archived template, an unknown merge field. */
export function notReadyReason(db: DatabaseSync, sequenceId: string): string | null {
  const steps = stepsWithTemplates(db, sequenceId);
  if (steps.length === 0) {
    return 'This sequence has no steps yet.';
  }
  for (const step of steps) {
    const { template } = step;
    if (template.archived_at) {
      return `Step ${step.position} uses the archived template "${template.name}".`;
    }
    const unknown = fillMergeFields(`${template.subject}\n${template.body}`, FILLED).unknown;
    if (unknown.length > 0) {
      return `Step ${step.position}: {{${unknown[0]}}} is not a merge field.`;
    }
  }
  return null;
}

export type PlanEntry = {
  contactId: string;
  name: string;
  email: string | null;
  skip: string | null;
};

type Candidate = {
  id: string;
  display_name: string;
  archived_at: string | null;
  found_by: string | null;
  met_at: string | null;
  business_purpose: string | null;
  do_not_email_at: string | null;
};

/** Why a contact marked Do not email is left out of an enrolment. */
export const DO_NOT_EMAIL_SKIP = 'Marked Do not email';

/** The sentence a contact found by Apollo gets until a banker has met them or recorded a purpose. */
export function apolloGuardSentence(name: string): string {
  return `${name} was found by Apollo and has not been met. Mark them as met, or record a business purpose for contacting them, before enrolling them in a sequence.`;
}

/** True for a contact Apollo found who is neither marked met nor given a business purpose. */
export function isGuarded(contact: Candidate): boolean {
  return contact.found_by === 'apollo' && !contact.met_at && !contact.business_purpose;
}

function primaryEmail(db: DatabaseSync, contactId: string): string | null {
  const row = db
    .prepare(
      `SELECT value_normalized AS email FROM contact_methods WHERE contact_id = ? AND kind = 'email'
       ORDER BY is_primary DESC, value_normalized LIMIT 1`,
    )
    .get(contactId) as { email: string } | undefined;
  return row?.email ?? null;
}

function isBouncing(db: DatabaseSync, contactId: string, email: string): boolean {
  const row = db
    .prepare(
      `SELECT 1 FROM contact_methods
       WHERE contact_id = ? AND kind = 'email' AND value_normalized = ? AND bounced_at IS NOT NULL`,
    )
    .get(contactId, email);
  return row !== undefined;
}

function skipReason(
  db: DatabaseSync,
  sequenceId: string,
  sender: Actor,
  contact: Candidate,
  email: string | null,
): string | null {
  if (contact.archived_at) {
    return 'Contact is archived';
  }
  if (contact.do_not_email_at) {
    return DO_NOT_EMAIL_SKIP;
  }
  if (isGuarded(contact)) {
    return apolloGuardSentence(contact.display_name);
  }
  if (!email) {
    return 'No email address';
  }
  if (isBouncing(db, contact.id, email)) {
    return 'Email bounced';
  }
  if (isExcluded(loadExclusions(db, sender.id), [email])) {
    return 'Address is on your exclusion list';
  }
  // Deliberately every team's: one contact is in a sequence once, and the unique index says so too.
  const everyTeam = visibleSql(SYSTEM_SIGHT, 'sequence_enrollments', 'sequence_enrollments');
  const open = db
    .prepare(
      `SELECT 1 FROM sequence_enrollments
       WHERE ${everyTeam} AND sequence_id = ? AND contact_id = ? AND status IN ('active', 'paused')`,
    )
    .get(sequenceId, contact.id);
  return open ? 'Already in this sequence' : null;
}

/** Who would be enrolled and who skipped, and why. The same function decides the real enrollment. */
export function planEnrollment(
  db: DatabaseSync,
  sequenceId: string,
  sender: Actor,
  contactIds: string[],
): PlanEntry[] {
  const lookup = db.prepare(
    `SELECT id, display_name, archived_at, found_by, met_at, business_purpose, do_not_email_at
     FROM contacts WHERE id = ?`,
  );
  return [...new Set(contactIds)].flatMap((contactId) => {
    const contact = lookup.get(contactId) as Candidate | undefined;
    if (!contact) {
      return [];
    }
    const email = primaryEmail(db, contactId);
    const skip = skipReason(db, sequenceId, sender, contact, email);
    return [{ contactId, name: contact.display_name, email, skip }];
  });
}
