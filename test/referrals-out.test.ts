import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadSight } from '../src/auth/sight.ts';
import { addDays } from '../src/domain/key-dates.ts';
import { periodStartOf } from '../src/domain/forecast.ts';
import { measure } from '../src/goals/progress.ts';
import { count, run, statusOf } from './helpers.ts';
import { buildTeams, crawl } from './sight-harness.ts';

const TODAY = new Date().toISOString().slice(0, 10);
const WINDOW = { from: addDays(TODAY, -1), to: addDays(TODAY, 1) };

function refer(
  teams: ReturnType<typeof buildTeams>,
  actor = teams.actors.northBanker,
  referredTo = 'Jordan Pike, mortgage loan officer',
) {
  return run(teams.db, actor, 'referralOut.create', {
    companyId: teams.companyId,
    product: 'referral_mortgage',
    referredTo,
    notes: 'Owner is buying a home in the spring.',
  });
}

test('a referral out is a deal on the Referrals out pipeline and a note on the company timeline', () => {
  const teams = buildTeams();
  const { db, actors } = teams;
  const made = refer(teams);
  const deal = db
    .prepare(
      `SELECT d.name, d.owner_id, d.referred_to, d.unit_id, s.name AS stage, p.referral_out
       FROM deals d JOIN pipeline_stages s ON s.id = d.stage_id JOIN pipelines p ON p.id = d.pipeline_id
       WHERE d.id = ?`,
    )
    .get(made.id) as Record<string, unknown>;
  assert.equal(deal.name, 'Mortgage referral: Shared Co');
  assert.equal(deal.owner_id, actors.northBanker.id);
  assert.equal(deal.stage, 'Sent');
  assert.equal(deal.referral_out, 1);
  assert.equal(deal.unit_id, teams.units.north, 'the referral stays in the sender team');
  const note = db
    .prepare(
      `SELECT a.subject, a.body FROM activities a JOIN activity_links l ON l.activity_id = a.id
       WHERE l.company_id = ? AND a.subject LIKE 'Referred to%'`,
    )
    .get(teams.companyId) as { subject: string; body: string };
  assert.equal(note.subject, 'Referred to Mortgage');
  assert.match(note.body, /Received by Jordan Pike/);
  // Opened (won) needs no amount; a product of another pipeline is refused.
  run(db, actors.northBanker, 'deal.win', { id: made.id }, 1);
  assert.equal(
    statusOf(() =>
      run(db, actors.northBanker, 'referralOut.create', {
        companyId: teams.companyId,
        product: 'term_loan',
      }),
    ),
    400,
  );
});

test('referrals count as referrals sent, never as deals won or pipeline', () => {
  const teams = buildTeams();
  const { db, actors } = teams;
  const made = refer(teams);
  run(db, actors.northBanker, 'deal.win', { id: made.id }, 1);
  const sight = loadSight(db, actors.northManager);
  const banker = { type: 'user' as const, id: actors.northBanker.id };
  assert.equal(measure(db, sight, banker, { metric: 'referrals_sent', product: null }, WINDOW), 1);
  assert.equal(
    measure(db, sight, banker, { metric: 'referrals_sent', product: 'referral_wealth' }, WINDOW),
    0,
  );
  assert.equal(measure(db, sight, banker, { metric: 'deals_won', product: null }, WINDOW), 0);
  run(db, actors.northManager, 'goal.set', {
    ownerType: 'user',
    ownerId: actors.northBanker.id,
    period: 'month',
    periodStart: periodStartOf('month', TODAY),
    metric: 'referrals_sent',
    target: 4,
  });
  assert.equal(count(db, 'goals'), 1);
});

test("the activity report and Goals show referrals sent; another team's never reach North", async () => {
  const teams = buildTeams();
  const { db, actors } = teams;
  refer(teams);
  refer(teams, actors.eastBanker, 'Walled Receiver');
  run(db, actors.northManager, 'goal.set', {
    ownerType: 'user',
    ownerId: actors.northBanker.id,
    period: 'month',
    periodStart: periodStartOf('month', TODAY),
    metric: 'referrals_sent',
    target: 4,
  });
  const report = `/reports/activity?from=${WINDOW.from}&to=${WINDOW.to}`;
  const company = `/companies/${teams.companyId}`;
  const paths = [report, company, '/goals', '/deals?kind=referral&status=all'];
  const pages = await crawl(db, actors.northManager, paths);
  assert.match(pages[report]!.text, /Referrals sent/);
  assert.match(pages[report]!.text, /kind=referral/);
  assert.match(pages['/goals']!.text, /Referrals sent/);
  assert.match(pages['/goals']!.text, /1 of 4/);
  assert.match(pages[company]!.text, /Jordan Pike/);
  assert.match(pages[company]!.text, /Refer to another department/);
  const listed = pages['/deals?kind=referral&status=all']!.text;
  assert.equal((listed.match(/Mortgage referral: Shared Co/g) ?? []).length > 0, true);
  for (const path of paths) {
    assert.doesNotMatch(pages[path]!.text, /Walled Receiver/, path);
  }
  const east = await crawl(db, actors.eastBanker, [company]);
  assert.match(east[company]!.text, /Walled Receiver/, 'East sees its own referral');
});
