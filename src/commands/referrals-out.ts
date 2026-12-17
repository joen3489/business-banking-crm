import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { referralOutPipeline } from '../domain/relationships.ts';
import { AppError } from '../errors.ts';
import { insertActivity, linkAudit } from './activity-store.ts';
import { firstStageOf, recordDealEvent } from './deal-support.ts';
import { defineCommand } from './gateway.ts';
import type { CommandRegistry } from './gateway.ts';
import { openStageTasksFor } from './stage-tasks.ts';
import {
  WRITERS,
  idField,
  insertRow,
  optionalId,
  optionalText,
  reload,
  requireRow,
  updateRow,
  versionOf,
} from './shared.ts';
import type { Row } from './shared.ts';

type Department = { key: string; label: string };
type CompanyHead = { id: string; legal_name: string; archived_at: string | null };

/** The department must be an active product of the Referrals out pipeline. */
function requireDepartment(db: DatabaseSync, pipelineId: string, key: string): Department {
  const row = db
    .prepare(
      `SELECT key, label FROM products
       WHERE key = ? AND pipeline_id = ? AND archived_at IS NULL`,
    )
    .get(key, pipelineId) as Department | undefined;
  if (!row) {
    throw new AppError(400, 'Choose the department the member is referred to');
  }
  return row;
}

function requirePipeline(db: DatabaseSync): string {
  const pipelineId = referralOutPipeline(db);
  if (!pipelineId) {
    throw new AppError(409, 'The Referrals out pipeline is archived');
  }
  return pipelineId;
}

function noteBody(referredTo: string | null, notes: string | null): string {
  const who = referredTo ? `Received by ${referredTo}.` : '';
  return [who, notes ?? ''].filter(Boolean).join('\n\n');
}

/**
 * A referral out, in one step: a deal on the Referrals out pipeline (stage Sent, owned by the sender,
 * so it stays in the sender's team) and a note on the company's timeline saying who it went to.
 */
const create = defineCommand({
  schema: z.strictObject({
    companyId: idField,
    product: z.string().min(1, 'Choose the department the member is referred to'),
    contactId: optionalId,
    referredTo: optionalText(200),
    notes: optionalText(2000),
  }),
  roles: WRITERS,
  handler: ({ db, actor, input, now }) => {
    const company = requireRow<CompanyHead>(db, 'companies', input.companyId, 'Company');
    if (company.archived_at) {
      throw new AppError(409, 'This company is archived');
    }
    if (input.contactId) {
      requireRow<Row>(db, 'contacts', input.contactId, 'Contact');
    }
    const pipelineId = requirePipeline(db);
    const department = requireDepartment(db, pipelineId, input.product);
    const stage = firstStageOf(db, pipelineId);
    const id = insertRow(db, 'deals', now, {
      name: `${department.label} referral: ${company.legal_name}`,
      company_id: company.id,
      pipeline_id: pipelineId,
      stage_id: stage.id,
      product: department.key,
      probability_bps: stage.default_probability_bps,
      stage_entered_at: now,
      owner_id: actor.id,
      primary_contact_id: input.contactId,
      referred_to: input.referredTo,
      origin: 'manual',
      created_by: actor.id,
    });
    recordDealEvent(db, {
      dealId: id,
      kind: 'created',
      fromStageId: null,
      toStageId: stage.id,
      actorId: actor.id,
      at: now,
    });
    const note = insertActivity(db, actor, now, {
      kind: 'note',
      subject: `Referred to ${department.label}`,
      body: noteBody(input.referredTo, input.notes) || null,
      targets: { companyId: company.id, contactId: input.contactId, dealId: id },
    });
    const tasks = openStageTasksFor(db, id, { actorId: actor.id, now });
    const noteRow = requireRow<Row>(db, 'activities', note, 'Activity');
    return {
      ...reload(db, 'deals', 'deal', id, null),
      related: [
        { recordType: 'activity', recordId: note, before: null, after: noteRow },
        ...linkAudit(db, note),
        ...tasks,
      ],
    };
  },
});

/** Who in the other department took the referral: a name, kept on the referral's deal. */
const setReceiver = defineCommand({
  schema: z.strictObject({ id: idField, referredTo: optionalText(200) }),
  roles: WRITERS,
  currentVersion: versionOf('deals'),
  handler: ({ db, input, now }) => {
    const before = requireRow<Row & { pipeline_id: string }>(db, 'deals', input.id, 'Deal');
    if (before.pipeline_id !== referralOutPipeline(db)) {
      throw new AppError(400, 'Only a referral out has a receiver');
    }
    updateRow(db, 'deals', before.id, now, { referred_to: input.referredTo });
    return reload(db, 'deals', 'deal', before.id, before);
  },
});

export const referralOutCommands: CommandRegistry = {
  'referralOut.create': create,
  'referralOut.setReceiver': setReceiver,
};
