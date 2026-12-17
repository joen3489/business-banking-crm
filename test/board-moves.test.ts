import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boardPage } from '../src/http/pages/boards.ts';
import { pipelineId, stageId, dealRow } from './deal-helpers.ts';
import { buildTeams, unguardedSql } from './sight-harness.ts';
import { startClient } from './sight-client.ts';

const BOARD = '/boards/commercial?owner=';

function movedLocation(location: string | null): URLSearchParams {
  assert.ok(location);
  return new URL(location, 'http://local').searchParams;
}

test('a stage move says what moved and Undo puts the deal back with an audit entry', async () => {
  const { db, actors, deals } = buildTeams();
  const web = await startClient(db);
  try {
    const lead = stageId(db, pipelineId(db), 'lead');
    const discovery = stageId(db, pipelineId(db), 'discovery');
    const moved = await web.post(actors.northBanker, `/deals/${deals.north}/move`, {
      stageId: discovery,
      fromStageId: lead,
      expectedVersion: '1',
      returnTo: BOARD,
    });
    assert.equal(moved.status, 303);
    const marks = movedLocation(moved.location);
    assert.equal(marks.get('moved'), deals.north);
    assert.equal(marks.get('from'), lead);
    assert.equal(marks.get('mv'), '2');

    const page = await web.get(actors.northBanker, moved.location ?? '');
    assert.match(page.text, /Moved North deal to Discovery ·/);
    assert.match(page.text, /<button[^>]*>Undo<\/button>/);
    assert.match(page.text, /name="expectedVersion" value="2"/);

    const undone = await web.post(actors.northBanker, `/deals/${deals.north}/move`, {
      stageId: lead,
      expectedVersion: '2',
      returnTo: `${BOARD}&undone=${deals.north}`,
    });
    assert.equal(undone.status, 303);
    assert.equal(dealRow(db, deals.north).stage_id, lead);
    const back = await web.get(actors.northBanker, undone.location ?? '');
    assert.match(back.text, /Moved North deal back to Lead/);
    const events = db
      .prepare("SELECT count(*) AS n FROM deal_events WHERE deal_id = ? AND kind = 'stage'")
      .get(deals.north) as { n: number };
    assert.equal(events.n, 2);
    const audited = db
      .prepare("SELECT count(*) AS n FROM audit_log WHERE command = 'deal.move' AND record_id = ?")
      .get(deals.north) as { n: number };
    assert.equal(audited.n, 2);
  } finally {
    web.close();
  }
});

test('Undo is refused with a conflict when the deal changed after the move', async () => {
  const { db, actors, deals } = buildTeams();
  const web = await startClient(db);
  try {
    const lead = stageId(db, pipelineId(db), 'lead');
    const discovery = stageId(db, pipelineId(db), 'discovery');
    await web.post(actors.northBanker, `/deals/${deals.north}/move`, {
      stageId: discovery,
      fromStageId: lead,
      expectedVersion: '1',
      returnTo: BOARD,
    });
    const edited = await web.post(actors.southBanker, `/deals/${deals.north}/forecast`, {
      forecastCategory: 'commit',
      expectedVersion: '2',
    });
    assert.equal(edited.status, 303);
    const undo = await web.post(actors.northBanker, `/deals/${deals.north}/move`, {
      stageId: lead,
      expectedVersion: '2',
      returnTo: BOARD,
    });
    assert.equal(undo.status, 409);
    assert.equal(dealRow(db, deals.north).stage_id, discovery);
  } finally {
    web.close();
  }
});

test('column totals count the viewer own sight only, and the move line hides a walled deal', async () => {
  const { db, actors, deals } = buildTeams();
  db.prepare('UPDATE deals SET amount_cents = 1_000_000 WHERE id = ?').run(deals.north);
  db.prepare('UPDATE deals SET amount_cents = 2_000_000 WHERE id = ?').run(deals.south);
  db.prepare('UPDATE deals SET amount_cents = 9_900_000 WHERE id = ?').run(deals.east);
  const web = await startClient(db);
  try {
    const north = await web.get(actors.northBanker, BOARD);
    assert.match(north.text, /2 deals · \$30,000(?!\.)/);
    // Weighted carries its tip; the figure follows the tip's label and its "?" button.
    const northWords = north.text
      .replaceAll(/<span role="tooltip"[^>]*>[^<]*<\/span>/g, '')
      .replaceAll(/<[^>]+>/g, ' ')
      .replaceAll(/\s+/g, ' ');
    assert.match(northWords, /Weighted \? \$3,000(?!\.)/);
    assert.doesNotMatch(north.text, /East deal|99,000/);
    const east = await web.get(actors.eastBanker, BOARD);
    assert.match(east.text, /1 deal · \$99,000(?!\.)/);
    assert.doesNotMatch(east.text, /North deal|South deal/);

    const lead = stageId(db, pipelineId(db), 'lead');
    const peek = await web.get(
      actors.northBanker,
      `${BOARD}&moved=${deals.east}&from=${lead}&mv=2`,
    );
    assert.doesNotMatch(peek.text, /Moved East deal|Undo/);
    const undoPeek = await web.get(actors.northBanker, `${BOARD}&undone=${deals.east}`);
    assert.doesNotMatch(undoPeek.text, /East deal/);

    const unguarded = await unguardedSql(db, () =>
      boardPage(
        db,
        actors.northBanker,
        'commercial',
        new URLSearchParams(`owner=&moved=${deals.east}`),
      ),
    );
    assert.deepEqual(unguarded, []);
  } finally {
    web.close();
  }
});

test('a card shows Back and Next stage buttons, a folded More, a stuck flag and the compact toggle', async () => {
  const { db, actors, deals } = buildTeams();
  db.prepare("UPDATE deals SET next_step = 'Call back' WHERE id = ?").run(deals.north);
  // Past the grace period, so the deal with no next step elsewhere on the board is stuck.
  db.prepare("UPDATE deals SET created_at = '2020-01-01T00:00:00.000Z'").run();
  const web = await startClient(db);
  try {
    const page = await web.get(actors.northBanker, `${BOARD}`);
    const card = page.text.split('<article class="board-card">')[1] ?? '';
    assert.match(card, /Next stage ›/);
    assert.doesNotMatch(card, /‹ Back/);
    assert.match(card, /<details class="board-more">\s*<summary>More<\/summary>/);
    const more = card.split('<details class="board-more">')[1] ?? '';
    assert.match(more, /Forecast/);
    assert.match(more, />Win</);
    assert.match(more, />Lose</);
    assert.doesNotMatch(card.split('<details class="board-more">')[0] ?? '', /Forecast|>Win</);
    assert.match(page.text, />Stuck</);
    assert.match(page.text, /Next: Call back/);
    assert.match(page.text, /class="board-scroll"/);
    assert.match(page.text, /href="\/boards\/commercial\?owner=&amp;compact=1"/);

    const compact = await web.get(actors.northBanker, `${BOARD}&compact=1`);
    assert.match(compact.text, /class="board-scroll board-compact"/);
    assert.match(compact.text, /aria-pressed="true"/);
    assert.match(
      compact.text,
      /name="returnTo" value="\/boards\/commercial\?owner=&amp;compact=1"/,
    );

    const discovery = stageId(db, pipelineId(db), 'discovery');
    await web.post(actors.northBanker, `/deals/${deals.north}/move`, {
      stageId: discovery,
      fromStageId: stageId(db, pipelineId(db), 'lead'),
      expectedVersion: '1',
      returnTo: BOARD,
    });
    const after = await web.get(actors.northBanker, `${BOARD}&moved=${deals.north}&from=x&mv=2`);
    assert.doesNotMatch(
      after.text,
      /name="returnTo" value="[^"]*moved=/,
      'cards do not carry the move marks',
    );

    const analyst = await web.get(actors.northAnalyst, BOARD);
    assert.doesNotMatch(analyst.text, /Next stage|<summary>More<\/summary>/);
  } finally {
    web.close();
  }
});
