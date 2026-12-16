import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import { configuredToday } from '../src/dates.ts';
import { addCompany, addContact, dealRow, eventsOf, pipelineId, stageId } from './deal-helpers.ts';
import {
  ADMIN,
  ANALYST,
  BANKER,
  MANAGER,
  OTHER_BANKER,
  freshDatabase,
  run,
  statusOf,
} from './helpers.ts';

function newDeal(db: DatabaseSync, extra: Record<string, unknown> = {}) {
  const pipeline = pipelineId(db);
  const created = run(db, BANKER, 'deal.create', {
    companyId: addCompany(db),
    pipelineId: pipeline,
    product: 'term_loan',
    requestedAmountCents: 25_000_000,
    ...extra,
  });
  return { ...created, pipeline };
}

test('deal.create starts at the first stage with defaults and a created event', () => {
  const db = freshDatabase();
  const deal = newDeal(db);
  const row = dealRow(db, deal.id);
  assert.equal(row.name, 'Acme Bakery LLC Term loan');
  assert.equal(row.stage_id, stageId(db, deal.pipeline, 'lead'));
  assert.equal(row.probability_bps, 1000);
  assert.equal(row.amount_cents, 25_000_000);
  assert.equal(row.requested_amount_cents, 25_000_000);
  assert.equal(row.owner_id, BANKER.id);
  assert.equal(row.origin, 'manual');
  assert.equal(row.status, 'open');
  const [event, ...rest] = eventsOf(db, deal.id);
  assert.equal(rest.length, 0);
  assert.equal(event?.kind, 'created');
  assert.equal(event?.human, 1);
  assert.equal(event?.actor_id, BANKER.id);
  assert.equal(event?.owner_id, BANKER.id);
  assert.equal(event?.amount_cents, 25_000_000);
});

test('deal.create takes an explicit name, no owner, contact and referral source', () => {
  const db = freshDatabase();
  const contact = addContact(db);
  const source = (
    db.prepare("SELECT id FROM referral_sources WHERE system_key = 'concept_website'").get() as {
      id: string;
    }
  ).id;
  const deal = newDeal(db, {
    name: 'Bakery expansion',
    ownerId: null,
    primaryContactId: contact,
    referralSourceId: source,
    referredOn: '2026-12-01',
    expectedCloseOn: '2027-03-01',
  });
  const row = dealRow(db, deal.id);
  assert.equal(row.name, 'Bakery expansion');
  assert.equal(row.owner_id, null);
  assert.equal(row.primary_contact_id, contact);
  assert.equal(row.referred_on, '2026-12-01');
});

test('deal.create refusals: analysts, missing records, referral date without a source', () => {
  const db = freshDatabase();
  const base = { companyId: addCompany(db), pipelineId: pipelineId(db), product: 'term_loan' };
  assert.equal(
    statusOf(() => run(db, ANALYST, 'deal.create', base)),
    403,
  );
  assert.equal(
    statusOf(() => run(db, BANKER, 'deal.create', { ...base, companyId: 'x' })),
    404,
  );
  assert.equal(
    statusOf(() => run(db, BANKER, 'deal.create', { ...base, pipelineId: 'x' })),
    404,
  );
  assert.equal(
    statusOf(() => run(db, BANKER, 'deal.create', { ...base, primaryContactId: 'x' })),
    404,
  );
  assert.equal(
    statusOf(() => run(db, BANKER, 'deal.create', { ...base, referredOn: '2026-12-01' })),
    400,
  );
  assert.equal(
    statusOf(() => run(db, BANKER, 'deal.create', { ...base, product: 'boat' })),
    400,
  );
});

test('deal.update changes details, is versioned, and an amount change writes an event', () => {
  const db = freshDatabase();
  const deal = newDeal(db);
  const input = {
    id: deal.id,
    name: 'Renamed',
    product: 'equipment',
    expectedCloseOn: '2027-01-15',
    amountCents: 30_000_000,
  };
  assert.equal(
    statusOf(() => run(db, ANALYST, 'deal.update', input, 1)),
    403,
  );
  const updated = run(db, BANKER, 'deal.update', input, 1);
  assert.equal(updated.version, 2);
  assert.equal(
    statusOf(() => run(db, BANKER, 'deal.update', input, 1)),
    409,
  );
  const events = eventsOf(db, deal.id);
  assert.equal(events.length, 2);
  assert.equal(events[1]?.kind, 'amount');
  assert.equal(events[1]?.amount_cents, 30_000_000);
  run(db, BANKER, 'deal.update', { ...input, name: 'Again' }, 2);
  assert.equal(eventsOf(db, deal.id).length, 2);
  assert.equal(dealRow(db, deal.id).requested_amount_cents, 25_000_000);
});

test('deal.setOwner: managers reassign, bankers only take an unowned deal; owner events', () => {
  const db = freshDatabase();
  const deal = newDeal(db);
  assert.equal(
    statusOf(() =>
      run(db, OTHER_BANKER, 'deal.setOwner', { id: deal.id, ownerId: OTHER_BANKER.id }, 1),
    ),
    403,
  );
  assert.equal(
    statusOf(() => run(db, ANALYST, 'deal.setOwner', { id: deal.id, ownerId: null }, 1)),
    403,
  );
  const cleared = run(db, MANAGER, 'deal.setOwner', { id: deal.id, ownerId: null }, 1);
  assert.equal(dealRow(db, deal.id).owner_id, null);
  assert.equal(
    statusOf(() => run(db, OTHER_BANKER, 'deal.setOwner', { id: deal.id, ownerId: BANKER.id }, 2)),
    403,
  );
  run(
    db,
    OTHER_BANKER,
    'deal.setOwner',
    { id: deal.id, ownerId: OTHER_BANKER.id },
    cleared.version,
  );
  assert.equal(dealRow(db, deal.id).owner_id, OTHER_BANKER.id);
  assert.equal(
    statusOf(() => run(db, MANAGER, 'deal.setOwner', { id: deal.id, ownerId: 'nobody' }, 3)),
    404,
  );
  const events = eventsOf(db, deal.id).filter((event) => event.kind === 'owner');
  assert.deepEqual(
    events.map((event) => event.owner_id),
    [null, OTHER_BANKER.id],
  );
});

test('deal.move goes to open stages of its own pipeline and resets stage entry and probability', () => {
  const db = freshDatabase();
  const deal = newDeal(db);
  const application = stageId(db, deal.pipeline, 'application');
  assert.equal(
    statusOf(() => run(db, ANALYST, 'deal.move', { id: deal.id, stageId: application }, 1)),
    403,
  );
  const moved = run(db, BANKER, 'deal.move', { id: deal.id, stageId: application }, 1);
  const row = dealRow(db, deal.id);
  assert.equal(row.stage_id, application);
  assert.equal(row.probability_bps, 4000);
  assert.equal(row.version, moved.version);
  const event = eventsOf(db, deal.id).at(-1);
  assert.equal(event?.kind, 'stage');
  assert.equal(event?.from_stage_id, stageId(db, deal.pipeline, 'lead'));
  assert.equal(event?.to_stage_id, application);
  assert.equal(
    statusOf(() => run(db, BANKER, 'deal.move', { id: deal.id, stageId: application }, 2)),
    409,
  );
  assert.equal(
    statusOf(() => run(db, BANKER, 'deal.move', { id: deal.id, stageId: application }, 1)),
    409,
  );
});

test('deal.move refuses won, lost, another pipeline, archived stages and closed deals', () => {
  const db = freshDatabase();
  const deal = newDeal(db);
  const move = (stage: string) => () =>
    run(db, BANKER, 'deal.move', { id: deal.id, stageId: stage }, 1);
  assert.equal(statusOf(move(stageId(db, deal.pipeline, 'booked'))), 400);
  assert.equal(statusOf(move(stageId(db, deal.pipeline, 'lost'))), 400);
  assert.equal(statusOf(move(stageId(db, pipelineId(db, 'sba'), 'application'))), 400);
  assert.equal(statusOf(move('nope')), 404);
  const unused = stageId(db, deal.pipeline, 'approved');
  run(db, ADMIN, 'pipeline.archiveStage', { id: unused }, 1);
  assert.equal(statusOf(move(unused)), 400);
  run(db, BANKER, 'deal.win', { id: deal.id }, 1);
  assert.equal(
    statusOf(() =>
      run(
        db,
        BANKER,
        'deal.move',
        { id: deal.id, stageId: stageId(db, deal.pipeline, 'discovery') },
        2,
      ),
    ),
    409,
  );
});

test('deal.win closes on the won stage with the closed amount and date', () => {
  const db = freshDatabase();
  const deal = newDeal(db);
  assert.equal(
    statusOf(() => run(db, ANALYST, 'deal.win', { id: deal.id }, 1)),
    403,
  );
  run(
    db,
    BANKER,
    'deal.win',
    { id: deal.id, closedAmountCents: 24_000_000, closedOn: '2026-12-08' },
    1,
  );
  const row = dealRow(db, deal.id);
  assert.equal(row.status, 'won');
  assert.equal(row.stage_id, stageId(db, deal.pipeline, 'booked'));
  assert.equal(row.closed_amount_cents, 24_000_000);
  assert.equal(row.amount_cents, 25_000_000);
  assert.equal(row.closed_on, '2026-12-08');
  assert.equal(row.probability_bps, 10_000);
  const event = eventsOf(db, deal.id).at(-1);
  assert.equal(event?.status, 'won');
  assert.equal(event?.amount_cents, 24_000_000);
  assert.equal(
    statusOf(() => run(db, BANKER, 'deal.win', { id: deal.id }, 2)),
    409,
  );
});

test('deal.win defaults the amount and date, and needs an amount from somewhere', () => {
  const db = freshDatabase();
  const deal = newDeal(db);
  run(db, BANKER, 'deal.win', { id: deal.id }, 1);
  assert.equal(dealRow(db, deal.id).closed_amount_cents, 25_000_000);
  assert.equal(dealRow(db, deal.id).closed_on, configuredToday());
  const blank = newDeal(db, { requestedAmountCents: null });
  assert.equal(
    statusOf(() => run(db, BANKER, 'deal.win', { id: blank.id }, 1)),
    400,
  );
  run(db, BANKER, 'deal.win', { id: blank.id, closedAmountCents: 100 }, 1);
});

test('deal.lose needs a reason from the vocabulary and records detail', () => {
  const db = freshDatabase();
  const deal = newDeal(db);
  assert.equal(
    statusOf(() => run(db, BANKER, 'deal.lose', { id: deal.id }, 1)),
    400,
  );
  assert.equal(
    statusOf(() => run(db, BANKER, 'deal.lose', { id: deal.id, lostReason: 'declined' }, 1)),
    400,
  );
  assert.equal(
    statusOf(() => run(db, ANALYST, 'deal.lose', { id: deal.id, lostReason: 'withdrew' }, 1)),
    403,
  );
  run(
    db,
    BANKER,
    'deal.lose',
    { id: deal.id, lostReason: 'withdrew', lostDetail: 'Sold the shop' },
    1,
  );
  const row = dealRow(db, deal.id);
  assert.equal(row.status, 'lost');
  assert.equal(row.lost_reason, 'withdrew');
  assert.equal(row.lost_detail, 'Sold the shop');
  assert.equal(row.stage_id, stageId(db, deal.pipeline, 'lost'));
  assert.equal(row.probability_bps, 0);
  assert.equal(row.closed_on, configuredToday());
  assert.equal(eventsOf(db, deal.id).at(-1)?.status, 'lost');
});

test('deal.reopen is for managers, clears closed fields and writes a reopened event', () => {
  const db = freshDatabase();
  const deal = newDeal(db);
  const discovery = stageId(db, deal.pipeline, 'discovery');
  assert.equal(
    statusOf(() => run(db, MANAGER, 'deal.reopen', { id: deal.id, stageId: discovery }, 1)),
    409,
  );
  run(db, BANKER, 'deal.lose', { id: deal.id, lostReason: 'other' }, 1);
  assert.equal(
    statusOf(() => run(db, BANKER, 'deal.reopen', { id: deal.id, stageId: discovery }, 2)),
    403,
  );
  assert.equal(
    statusOf(() =>
      run(
        db,
        MANAGER,
        'deal.reopen',
        { id: deal.id, stageId: stageId(db, deal.pipeline, 'booked') },
        2,
      ),
    ),
    400,
  );
  run(db, MANAGER, 'deal.reopen', { id: deal.id, stageId: discovery }, 2);
  const row = dealRow(db, deal.id);
  assert.equal(row.status, 'open');
  assert.equal(row.closed_on, null);
  assert.equal(row.lost_reason, null);
  assert.equal(row.closed_amount_cents, null);
  assert.equal(row.stage_id, discovery);
  assert.equal(row.probability_bps, 2000);
  const event = eventsOf(db, deal.id).at(-1);
  assert.equal(event?.kind, 'reopened');
  assert.equal(event?.status, 'open');
});

test('events from system and import actors are not human', async () => {
  const { recordDealEvent } = await import('../src/commands/deals.ts');
  const db = freshDatabase();
  const deal = newDeal(db);
  for (const actorId of ['system:concept', 'import:hubspot', 'someone']) {
    recordDealEvent(db, {
      dealId: deal.id,
      kind: 'owner',
      fromStageId: null,
      toStageId: null,
      actorId,
      at: '2026-12-09T00:00:00.000Z',
    });
  }
  assert.deepEqual(
    eventsOf(db, deal.id)
      .slice(1)
      .map((event) => event.human),
    [0, 0, 1],
  );
  assert.throws(() => db.prepare('DELETE FROM deal_events').run(), /append-only/);
});
