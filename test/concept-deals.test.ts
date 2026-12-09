import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { runCommand } from '../src/commands/index.ts';
import { ADMIN, BANKER, MANAGER, count, freshDatabase, run, statusOf } from './helpers.ts';
import { addCompany, addContact, dealRow, pipelineId, stageId } from './deal-helpers.ts';
import { basePayload, dealByCase, postIntake, startApp } from './concept-harness.ts';
import type { Started } from './concept-harness.ts';

async function withApp(body: (db: DatabaseSync, app: Started) => Promise<void>): Promise<void> {
  const db = freshDatabase();
  const app = await startApp(db);
  try {
    await body(db, app);
  } finally {
    app.close();
  }
}

function stageKeyOf(db: DatabaseSync, deal: Record<string, unknown>): string {
  const row = db
    .prepare('SELECT key FROM pipeline_stages WHERE id = ?')
    .get(deal['stage_id'] as string) as { key: string };
  return row.key;
}

function pipelineKeyOf(db: DatabaseSync, deal: Record<string, unknown>): string {
  const row = db
    .prepare('SELECT key FROM pipelines WHERE id = ?')
    .get(deal['pipeline_id'] as string) as { key: string };
  return row.key;
}

function addEmail(db: DatabaseSync, contactId: string, email: string): void {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO contact_methods (id, contact_id, kind, value, value_normalized, is_primary,
       created_at, updated_at) VALUES (?, ?, 'email', ?, ?, 1, ?, ?)`,
  ).run(randomUUID(), contactId, email, email.toLowerCase(), now, now);
}

/** A person moves the deal to the given stage with the real command. */
function personMoves(db: DatabaseSync, caseId: string, stageKey: string): void {
  const deal = dealByCase(db, caseId);
  const stage = stageId(db, deal['pipeline_id'] as string, stageKey);
  run(db, BANKER, 'deal.move', { id: deal['id'], stageId: stage }, deal['version'] as number);
}

test('a new case creates the contact, company, deal, links and one note', async () => {
  await withApp(async (db, app) => {
    const response = await postIntake(app, basePayload());
    assert.equal(response.status, 200);
    const deal = dealByCase(db);
    assert.equal(response.json['id'], deal['id']);
    assert.equal(deal['origin'], 'concept');
    assert.equal(deal['owner_id'], null);
    assert.equal(deal['status'], 'open');
    assert.equal(pipelineKeyOf(db, deal), 'commercial');
    assert.equal(stageKeyOf(db, deal), 'lead');
    assert.equal(deal['product'], 'term_loan');
    assert.equal(deal['requested_amount_cents'], 25_000_000);
    assert.equal(deal['concept_room_url'], 'https://concept.example/room/abc?access=banker');
    assert.equal(deal['concept_memo_url'], 'https://concept.example/memo/abc?access=banker');
    const source = db
      .prepare("SELECT id FROM referral_sources WHERE system_key = 'concept_website'")
      .get() as { id: string };
    assert.equal(deal['referral_source_id'], source.id);
    const company = db
      .prepare('SELECT * FROM companies WHERE id = ?')
      .get(deal['company_id'] as string) as Record<string, unknown>;
    assert.equal(company['lifecycle'], 'prospect');
    assert.equal(company['first_referral_source_id'], source.id);
    assert.equal(count(db, 'company_contacts'), 1);
    const role = db.prepare('SELECT role, contact_id FROM deal_contacts').get() as {
      role: string;
      contact_id: string;
    };
    assert.equal(role.role, 'decision_maker');
    assert.equal(role.contact_id, deal['primary_contact_id']);
    const event = db.prepare('SELECT kind, human FROM deal_events').get() as {
      kind: string;
      human: number;
    };
    assert.deepEqual({ ...event }, { kind: 'created', human: 0 });
    const note = db.prepare('SELECT * FROM activities').get() as Record<string, string>;
    assert.equal(note['origin'], 'concept');
    assert.equal(note['kind'], 'note');
    assert.equal(note['concept_deal_id'], deal['id']);
    assert.match(note['body']!, /Needs equipment financing/);
    assert.match(note['body']!, /Member: I need an oven/);
    assert.match(note['body']!, /concept\.example\/room\/abc/);
    assert.match(note['body']!, /concept\.example\/memo\/abc/);
    const audit = db
      .prepare("SELECT DISTINCT actor_id FROM audit_log WHERE command = 'concept.intake'")
      .all() as { actor_id: string }[];
    assert.deepEqual(
      audit.map((row) => row.actor_id),
      ['system:concept'],
    );
  });
});

test('the track picks the pipeline once: sba, financing, otherwise deposits', async () => {
  await withApp(async (db, app) => {
    const tracks = { sba: 'sba', financing: 'commercial', deposits: 'deposits', other: 'deposits' };
    for (const [track, pipeline] of Object.entries(tracks)) {
      const caseId = `case-${track}`;
      const email = `${track}@example.test`;
      const contact = { firstName: 'A', email };
      await postIntake(app, basePayload({ caseId, track, contact }));
      assert.equal(pipelineKeyOf(db, dealByCase(db, caseId)), pipeline);
    }
    await postIntake(
      app,
      basePayload({ caseId: 'case-sba', track: 'deposits', updatedAt: '2026-12-02T10:00:00.000Z' }),
    );
    assert.equal(pipelineKeyOf(db, dealByCase(db, 'case-sba')), 'sba');
  });
});

test('a repeated post is idempotent; a newer post updates the note in place', async () => {
  await withApp(async (db, app) => {
    const body = basePayload();
    await postIntake(app, body);
    const again = await postIntake(app, body);
    assert.equal(again.status, 200);
    assert.equal(count(db, 'deals'), 1);
    assert.equal(count(db, 'activities'), 1);
    assert.equal(count(db, 'contacts'), 1);
    const newer = basePayload({
      updatedAt: '2026-12-02T10:00:00.000Z',
      summary: 'Now also wants a line of credit.',
    });
    assert.equal((await postIntake(app, newer)).status, 200);
    assert.equal(count(db, 'deals'), 1);
    assert.equal(count(db, 'activities'), 1);
    const note = db.prepare('SELECT body FROM activities').get() as { body: string };
    assert.match(note.body, /line of credit/);
    assert.doesNotMatch(note.body, /equipment financing/);
    assert.equal(dealByCase(db)['concept_updated_at'], '2026-12-02T10:00:00.000Z');
  });
});

test('an older updatedAt is a no-op that still answers 200', async () => {
  await withApp(async (db, app) => {
    await postIntake(app, basePayload({ updatedAt: '2026-12-05T10:00:00.000Z' }));
    const before = dealByCase(db);
    const stale = basePayload({ updatedAt: '2026-12-01T10:00:00.000Z', summary: 'old news' });
    const response = await postIntake(app, stale);
    assert.equal(response.status, 200);
    assert.equal(response.json['result'], 'ignored');
    assert.deepEqual(dealByCase(db), before);
    const note = db.prepare('SELECT body FROM activities').get() as { body: string };
    assert.doesNotMatch(note.body, /old news/);
  });
});

test('an email on exactly one contact reuses it and its only company', async () => {
  await withApp(async (db, app) => {
    const company = addCompany(db, 'Existing Bakery Inc');
    const contact = addContact(db, 'Pat Baker');
    addEmail(db, contact, 'Pat@Bakery.example');
    run(db, ADMIN, 'companyContact.add', { companyId: company, contactId: contact, role: 'owner' });
    await postIntake(app, basePayload());
    const deal = dealByCase(db);
    assert.equal(deal['primary_contact_id'], contact);
    assert.equal(deal['company_id'], company);
    assert.equal(count(db, 'contacts'), 1);
    assert.equal(count(db, 'companies'), 1);
  });
});

test('an email on several contacts creates a new contact and never merges', async () => {
  await withApp(async (db, app) => {
    const first = addContact(db, 'Pat Baker');
    const second = addContact(db, 'Patricia Baker');
    addEmail(db, first, 'pat@bakery.example');
    addEmail(db, second, 'pat@bakery.example');
    await postIntake(app, basePayload());
    const deal = dealByCase(db);
    assert.notEqual(deal['primary_contact_id'], first);
    assert.notEqual(deal['primary_contact_id'], second);
    assert.equal(count(db, 'contacts'), 3);
    assert.equal(count(db, 'companies'), 1);
  });
});

test('the concept moves a deal on a concept stage until a person moves it', async () => {
  await withApp(async (db, app) => {
    await postIntake(app, basePayload());
    await postIntake(
      app,
      basePayload({ updatedAt: '2026-12-02T10:00:00.000Z', stage: 'meeting_booked' }),
    );
    assert.equal(stageKeyOf(db, dealByCase(db)), 'discovery');
    const moves = db.prepare("SELECT human FROM deal_events WHERE kind = 'stage'").all();
    assert.deepEqual(
      moves.map((row) => row['human']),
      [0],
    );
    personMoves(db, 'case-1', 'application');
    await postIntake(app, basePayload({ updatedAt: '2026-12-03T10:00:00.000Z', stage: 'new' }));
    assert.equal(stageKeyOf(db, dealByCase(db)), 'application');
  });
});

test('a person moving the deal off and back onto a concept stage still blocks the concept', async () => {
  await withApp(async (db, app) => {
    await postIntake(app, basePayload());
    personMoves(db, 'case-1', 'discovery');
    await postIntake(app, basePayload({ updatedAt: '2026-12-03T10:00:00.000Z', stage: 'new' }));
    assert.equal(stageKeyOf(db, dealByCase(db)), 'discovery');
  });
});

test('a dead outcome on a concept stage moves the deal to Lost with the mapped reason', async () => {
  await withApp(async (db, app) => {
    await postIntake(app, basePayload());
    const dead = { status: 'dead', reason: 'chose_competitor' };
    await postIntake(app, basePayload({ updatedAt: '2026-12-02T10:00:00.000Z', outcome: dead }));
    const deal = dealByCase(db);
    assert.equal(deal['status'], 'lost');
    assert.equal(deal['lost_reason'], 'chose_another_lender');
    assert.equal(stageKeyOf(db, deal), 'lost');
    assert.equal(count(db, 'tasks'), 0);
    const note = db.prepare('SELECT body FROM activities').get() as { body: string };
    assert.match(note.body, /dead \(Chose another lender\)/);
    assert.doesNotMatch(note.body, /chose_competitor|chose_another_lender/);
  });
});

test('a dead outcome after a person moved the deal updates the note and tasks the owner', async () => {
  await withApp(async (db, app) => {
    await postIntake(app, basePayload());
    personMoves(db, 'case-1', 'application');
    const deal = dealByCase(db);
    run(
      db,
      MANAGER,
      'deal.setOwner',
      { id: deal['id'], ownerId: BANKER.id },
      deal['version'] as number,
    );
    const dead = { status: 'dead', reason: 'withdrew' };
    const update = basePayload({ updatedAt: '2026-12-02T10:00:00.000Z', outcome: dead });
    await postIntake(app, update);
    await postIntake(app, { ...update, updatedAt: '2026-12-02T11:00:00.000Z' });
    const after = dealByCase(db);
    assert.equal(after['status'], 'open');
    assert.equal(stageKeyOf(db, after), 'application');
    const tasks = db.prepare('SELECT owner_id, deal_id FROM tasks').all();
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0]!['owner_id'], BANKER.id);
    const note = db.prepare('SELECT body FROM activities').get() as { body: string };
    assert.match(note.body, /dead \(Withdrew\)/);
  });
});

test('a dead outcome on an unowned deal the concept no longer controls opens no task', async () => {
  await withApp(async (db, app) => {
    await postIntake(app, basePayload());
    personMoves(db, 'case-1', 'application');
    const dead = { status: 'dead', reason: 'no_response' };
    await postIntake(app, basePayload({ updatedAt: '2026-12-02T10:00:00.000Z', outcome: dead }));
    assert.equal(count(db, 'tasks'), 0);
    assert.equal(dealByCase(db)['status'], 'open');
    const note = db.prepare('SELECT body FROM activities').get() as { body: string };
    assert.match(note.body, /no owner, so no task was opened/);
  });
});

test('a closed outcome is recorded on the note only', async () => {
  await withApp(async (db, app) => {
    await postIntake(app, basePayload());
    const closed = { status: 'closed' };
    await postIntake(app, basePayload({ updatedAt: '2026-12-02T10:00:00.000Z', outcome: closed }));
    const deal = dealByCase(db);
    assert.equal(deal['status'], 'open');
    assert.equal(count(db, 'tasks'), 0);
    const note = db.prepare('SELECT body FROM activities').get() as { body: string };
    assert.match(note.body, /Concept outcome: closed/);
    assert.equal(dealRow(db, deal['id'] as string)['status'], 'open');
  });
});

test('concept.intake is refused to every human actor', () => {
  const db = freshDatabase();
  const { roomPath, memoPath, ...rest } = basePayload();
  void roomPath;
  void memoPath;
  const input = {
    ...rest,
    roomUrl: 'https://concept.example/room/x',
    memoUrl: 'https://concept.example/memo/x',
  };
  for (const actor of [ADMIN, MANAGER, BANKER]) {
    assert.equal(
      statusOf(() =>
        runCommand(db, actor, {
          command: 'concept.intake',
          idempotencyKey: randomUUID(),
          input,
        }),
      ),
      403,
    );
  }
  assert.equal(count(db, 'deals'), 0);
  assert.ok(pipelineId(db));
});

test('referred elsewhere keeps its own lost reason and a plain label in the note', async () => {
  await withApp(async (db, app) => {
    await postIntake(app, basePayload());
    const dead = { status: 'dead', reason: 'referred_elsewhere' };
    const response = await postIntake(
      app,
      basePayload({ updatedAt: '2026-12-02T10:00:00.000Z', outcome: dead }),
    );
    assert.equal(response.status, 200);
    assert.equal(dealByCase(db)['lost_reason'], 'referred_elsewhere');
    const note = db.prepare('SELECT body FROM activities').get() as { body: string };
    assert.match(note.body, /dead \(Referred elsewhere\)/);
    assert.doesNotMatch(note.body, /referred_elsewhere|not_a_fit/);
  });
});

test('a new case at meeting_booked falls back to the new stage when that stage is archived', async () => {
  await withApp(async (db, app) => {
    db.prepare(
      "UPDATE pipeline_stages SET archived = 1 WHERE concept_key = 'meeting_booked'",
    ).run();
    const response = await postIntake(app, basePayload({ stage: 'meeting_booked' }));
    assert.equal(response.status, 200);
    assert.equal(stageKeyOf(db, dealByCase(db)), 'lead');
  });
});

test('entity types match case-insensitively and by common wording', async () => {
  await withApp(async (db, app) => {
    const wordings: [string, string | null][] = [
      ['S corp', 's_corp'],
      ['LLC', 'llc'],
      ['Sole Proprietor', 'sole_proprietor'],
      ['non-profit', 'nonprofit'],
      ['wizard guild', null],
    ];
    for (const [index, [wording, key]] of wordings.entries()) {
      const caseId = `entity-${index}`;
      const business = { name: `Entity Co ${index}`, entityType: wording };
      const contact = { firstName: 'Pat', email: `pat${index}@entity.example` };
      await postIntake(app, basePayload({ caseId, business, contact }));
      const company = db
        .prepare('SELECT entity_type FROM companies WHERE legal_name = ?')
        .get(business.name) as { entity_type: string | null };
      assert.equal(company.entity_type, key, wording);
    }
  });
});
