import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  INSIGHT_RULES,
  INSIGHT_THRESHOLDS,
  goneQuiet,
  industryHeadwinds,
  insightsFor,
  loopInRm,
  noDecisionMaker,
  noTreasury,
  renewalComing,
  roomToGrow,
  stalledDeal,
} from '../src/insights/rules.ts';
import type { InsightData } from '../src/insights/rules.ts';

/** A company with nothing wrong: no rule fires on it. */
function calm(over: Partial<InsightData> = {}): InsightData {
  return {
    today: '2026-12-11',
    revenue: { cents: 100_000_000, source: 'CRM' },
    deposits: { cents: 60_000_000, source: 'Tableau, Dec 10, 2026' },
    industry: { outlook: 'stable', name: 'Trucking', source: 'Vertical IQ, Dec 1, 2026' },
    maturities: [],
    hasWork: true,
    lastActivityOn: '2026-12-01',
    openDeals: [{ name: 'Fleet loan', stage: 'Proposal', daysInStage: 5 }],
    officialRm: { id: 'rm', name: 'Priya Nair' },
    meeting: { crmSide: [{ id: 'rm', name: 'Priya Nair' }] },
    people: [{ title: 'Owner', dealRoles: [] }],
    holdings: { held: ['Deposits'], treasury: true, treasuryDealOpen: false, source: 'Tableau' },
    ...over,
  };
}

test('a calm company raises no flag', () => {
  assert.deepEqual(insightsFor(calm()), []);
});

test('room to grow: fires at three times deposits, with the numbers and where they came from', () => {
  const data = calm({
    revenue: { cents: 5_200_000_000, source: 'Apollo, Dec 11, 2026' },
    deposits: { cents: 1_420_000_000, source: 'Tableau, Dec 10, 2026' },
  });
  const flag = roomToGrow(data);
  assert.match(flag?.title ?? '', /^Room to grow/);
  assert.equal(
    flag?.why,
    'Estimated revenue $52.0M (Apollo, Dec 11, 2026); deposits with us $14.2M (Tableau, Dec 10, 2026). They do about $37.8M of banking elsewhere.',
  );
  assert.equal(flag?.source, 'Apollo, Dec 11, 2026; Tableau, Dec 10, 2026');
});

test('room to grow: exactly three times fires, just under does not, and no deposits column skips it', () => {
  const at = (revenue: number) =>
    roomToGrow(
      calm({ revenue: { cents: revenue, source: 'CRM' }, deposits: { cents: 100, source: 'T' } }),
    );
  assert.ok(at(100 * INSIGHT_THRESHOLDS.roomToGrowRatio));
  assert.equal(at(100 * INSIGHT_THRESHOLDS.roomToGrowRatio - 1), null);
  assert.equal(roomToGrow(calm({ deposits: null })), null);
  assert.equal(roomToGrow(calm({ revenue: null })), null);
});

test('industry headwinds: fires on a declining outlook only', () => {
  const declining = industryHeadwinds(
    calm({
      industry: { outlook: 'declining', name: 'Trucking', source: 'Vertical IQ, Dec 1, 2026' },
    }),
  );
  assert.match(declining?.title ?? '', /review covenants on existing loans/);
  assert.match(
    declining?.why ?? '',
    /outlook for Trucking is declining \(Vertical IQ, Dec 1, 2026\)/,
  );
  assert.equal(industryHeadwinds(calm()), null);
  assert.equal(industryHeadwinds(calm({ industry: null })), null);
});

test('renewal coming: a maturity within 180 days fires, one beyond or past does not', () => {
  const on = (date: string) => ({ label: 'Loan DL-1', on: date, source: 'CRM loans' });
  const flag = renewalComing(calm({ maturities: [on('2027-03-01'), on('2027-05-01')] }));
  assert.match(flag?.why ?? '', /Loan DL-1 matures Mar 1, 2027, in 80 days \(CRM loans\)\. 1 more/);
  assert.ok(renewalComing(calm({ maturities: [on('2027-06-09')] })), 'day 180 counts');
  assert.equal(renewalComing(calm({ maturities: [on('2027-06-10')] })), null);
  assert.equal(renewalComing(calm({ maturities: [on('2026-12-01')] })), null);
  assert.equal(renewalComing(calm()), null);
});

test('gone quiet: fires past 90 days or with no activity, only while there is an open deal or loan', () => {
  const flag = goneQuiet(calm({ lastActivityOn: '2026-08-01' }));
  assert.match(flag?.why ?? '', /last activity was Aug 1, 2026, 132 days ago/);
  assert.ok(goneQuiet(calm({ lastActivityOn: null })));
  assert.equal(goneQuiet(calm({ lastActivityOn: '2026-09-12' })), null, '90 days is not over');
  assert.ok(goneQuiet(calm({ lastActivityOn: '2026-09-11' })));
  assert.equal(goneQuiet(calm({ lastActivityOn: '2025-01-01', hasWork: false })), null);
});

test('stalled deal: fires past 30 days in the stage, naming the longest', () => {
  const flag = stalledDeal(
    calm({
      openDeals: [
        { name: 'A', stage: 'Proposal', daysInStage: 31 },
        { name: 'B', stage: 'Underwriting', daysInStage: 45 },
      ],
    }),
  );
  assert.match(flag?.why ?? '', /"B" has been in Underwriting for 45 days/);
  assert.equal(
    stalledDeal(calm({ openDeals: [{ name: 'A', stage: 'P', daysInStage: 30 }] })),
    null,
  );
  assert.equal(stalledDeal(calm({ openDeals: [] })), null);
});

test('loop in the RM: fires when the manager is not on the meeting, never without a meeting', () => {
  const away = calm({ meeting: { crmSide: [{ id: 'tom', name: 'Tom Reyes' }] } });
  assert.match(
    loopInRm(away)?.why ?? '',
    /Priya Nair is the official relationship manager but is not on this meeting \(Tom Reyes\)/,
  );
  assert.equal(loopInRm(calm()), null);
  assert.equal(loopInRm(calm({ meeting: null })), null);
  assert.equal(loopInRm(calm({ officialRm: null, meeting: away.meeting })), null);
});

test('no decision-maker known: fires unless a deal role or a title names one', () => {
  const nobody = calm({ people: [{ title: 'Bookkeeper', dealRoles: ['financial_contact'] }] });
  assert.match(noDecisionMaker(nobody)?.why ?? '', /None of the 1 people on file/);
  assert.match(noDecisionMaker(calm({ people: [] }))?.why ?? '', /No people are on file/);
  assert.equal(
    noDecisionMaker(calm({ people: [{ title: null, dealRoles: ['decision_maker'] }] })),
    null,
  );
  for (const title of [
    'Owner',
    'President',
    'CEO',
    'CFO',
    'Controller',
    'Chief Executive Officer',
  ]) {
    assert.equal(noDecisionMaker(calm({ people: [{ title, dealRoles: [] }] })), null, title);
  }
  assert.ok(noDecisionMaker(calm({ people: [{ title: 'Ownership analyst', dealRoles: [] }] })));
});

test('at most five flags, in the fixed priority, and the lowest priorities are the ones dropped', () => {
  const noisy = calm({
    revenue: { cents: 900_000_000, source: 'CRM' },
    industry: { outlook: 'declining', name: 'Trucking', source: 'Vertical IQ, Dec 1, 2026' },
    maturities: [{ label: 'Loan DL-1', on: '2027-02-01', source: 'CRM loans' }],
    lastActivityOn: '2026-01-01',
    openDeals: [{ name: 'A', stage: 'Proposal', daysInStage: 60 }],
    meeting: { crmSide: [] },
    people: [],
  });
  const ids = INSIGHT_RULES.filter((rule) => rule.run(noisy)).map((rule) => rule.id);
  assert.equal(ids.length, 7);
  const shown = insightsFor(noisy);
  assert.equal(shown.length, INSIGHT_THRESHOLDS.maxFlags);
  assert.deepEqual(
    shown.map((flag) => flag.title.split(':')[0]),
    ['Renewal coming', 'Room to grow', 'Industry headwinds', 'Stalled deal', 'Loop in the RM'],
  );
});

test('no treasury products: fires when something is held and no treasury is held or open', () => {
  const held = { held: ['Deposits'], treasury: false, treasuryDealOpen: false, source: 'Tableau' };
  const fired = noTreasury(calm({ holdings: held }));
  assert.match(fired?.title ?? '', /No treasury products/);
  assert.match(fired?.why ?? '', /hold Deposits with us/);
  assert.equal(noTreasury(calm({ holdings: { ...held, treasuryDealOpen: true } })), null);
  assert.equal(noTreasury(calm({ holdings: { ...held, held: [] } })), null);
  assert.equal(noTreasury(calm()), null);
});
