import { z } from 'zod';
import { requireManages } from '../auth/scope.ts';
import { AppError } from '../errors.ts';
import { configuredToday } from '../dates.ts';
import { COMPETITORS, LOST_REASONS, vocabField } from '../domain/vocab.ts';
import { needsNoAmount } from '../domain/relationships.ts';
import { closingStageOf, openStageOf, recordDealEvent, requireOpenDeal } from './deal-support.ts';
import type { DealRow } from './deal-support.ts';
import { openReferralThanks } from './referrals.ts';
import { requireStageRules } from './stage-rules.ts';
import { openStageTasksFor } from './stage-tasks.ts';
import { defineCommand } from './gateway.ts';
import type { CommandRegistry } from './gateway.ts';
import {
  MANAGERS,
  WRITERS,
  idField,
  optionalCount,
  optionalDate,
  optionalText,
  reload,
  requireRow,
  updateRow,
  versionOf,
} from './shared.ts';

/** The lost reason that may name the lender the member chose. */
export const CHOSE_ANOTHER_LENDER = 'chose_another_lender';

const win = defineCommand({
  schema: z.strictObject({
    id: idField,
    closedAmountCents: optionalCount,
    closedOn: optionalDate,
  }),
  roles: WRITERS,
  currentVersion: versionOf('deals'),
  handler: ({ db, actor, input, now }) => {
    const before = requireRow<DealRow>(db, 'deals', input.id, 'Deal');
    requireOpenDeal(before);
    const closedAmount = input.closedAmountCents ?? before.amount_cents;
    // A relationship won ("Banking with us") needs no amount; its product deals carry the money.
    // A referral out opened in another department has none of ours either.
    if (closedAmount === null && !needsNoAmount(db, before.pipeline_id)) {
      throw new AppError(400, 'Enter the closed amount to win this deal');
    }
    const stage = closingStageOf(db, before.pipeline_id, 'won');
    requireStageRules(db, actor.id, before, stage);
    updateRow(db, 'deals', input.id, now, {
      stage_id: stage.id,
      stage_entered_at: now,
      probability_bps: stage.default_probability_bps,
      status: 'won',
      closed_amount_cents: closedAmount,
      closed_on: input.closedOn ?? configuredToday(),
    });
    recordDealEvent(db, {
      dealId: input.id,
      kind: 'stage',
      fromStageId: before.stage_id,
      toStageId: stage.id,
      actorId: actor.id,
      at: now,
    });
    const thanks = openReferralThanks(db, input.id, actor.id, now);
    const tasks = openStageTasksFor(db, input.id, { actorId: actor.id, now });
    const outcome = reload(db, 'deals', 'deal', input.id, before);
    return { ...outcome, related: [...(thanks ? [thanks] : []), ...tasks] };
  },
});

const lose = defineCommand({
  schema: z.strictObject({
    id: idField,
    lostReason: vocabField(LOST_REASONS),
    lostDetail: optionalText(500),
    lostCompetitor: vocabField(COMPETITORS)
      .nullish()
      .transform((value) => value ?? null),
    closedOn: optionalDate,
  }),
  roles: WRITERS,
  currentVersion: versionOf('deals'),
  handler: ({ db, actor, input, now }) => {
    const before = requireRow<DealRow>(db, 'deals', input.id, 'Deal');
    requireOpenDeal(before);
    // Which lender is asked only when the member chose another lender.
    if (input.lostCompetitor && input.lostReason !== CHOSE_ANOTHER_LENDER) {
      throw new AppError(400, 'Name the lender only when the reason is "Chose another lender"');
    }
    const stage = closingStageOf(db, before.pipeline_id, 'lost');
    updateRow(db, 'deals', input.id, now, {
      stage_id: stage.id,
      stage_entered_at: now,
      probability_bps: stage.default_probability_bps,
      status: 'lost',
      lost_reason: input.lostReason,
      lost_detail: input.lostDetail,
      lost_competitor: input.lostCompetitor,
      closed_on: input.closedOn ?? configuredToday(),
    });
    recordDealEvent(db, {
      dealId: input.id,
      kind: 'stage',
      fromStageId: before.stage_id,
      toStageId: stage.id,
      actorId: actor.id,
      at: now,
    });
    return reload(db, 'deals', 'deal', input.id, before);
  },
});

const reopen = defineCommand({
  schema: z.strictObject({ id: idField, stageId: idField }),
  roles: MANAGERS,
  currentVersion: versionOf('deals'),
  handler: ({ db, actor, input, now, sight }) => {
    const before = requireRow<DealRow>(db, 'deals', input.id, 'Deal');
    requireManages(sight, before.unit_id);
    if (before.status === 'open') {
      throw new AppError(409, 'This deal is still open');
    }
    const stage = openStageOf(db, before.pipeline_id, input.stageId);
    updateRow(db, 'deals', input.id, now, {
      stage_id: stage.id,
      stage_entered_at: now,
      probability_bps: stage.default_probability_bps,
      status: 'open',
      closed_amount_cents: null,
      closed_on: null,
      lost_reason: null,
      lost_detail: null,
      lost_competitor: null,
    });
    recordDealEvent(db, {
      dealId: input.id,
      kind: 'reopened',
      fromStageId: before.stage_id,
      toStageId: stage.id,
      actorId: actor.id,
      at: now,
    });
    return reload(db, 'deals', 'deal', input.id, before);
  },
});

export const dealCloseCommands: CommandRegistry = {
  'deal.win': win,
  'deal.lose': lose,
  'deal.reopen': reopen,
};
