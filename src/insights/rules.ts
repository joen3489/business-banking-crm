import type { Outlook } from '../enrichment/types.ts';
import { compactMoney, daysBetween, shortDate } from './format.ts';

/**
 * Every number the insight rules compare against, in one place. `docs/insights.md` documents each.
 * The rules are fixed and deterministic: no AI, and every flag says why it fired.
 */
export const INSIGHT_THRESHOLDS = {
  /** Room to grow: estimated revenue is at least this many times the deposits with us. */
  roomToGrowRatio: 3,
  /** Renewal coming: a loan or loan fact matures within this many days. */
  renewalDays: 180,
  /** Gone quiet: no activity for more than this many days on a company with an open deal or a loan. */
  quietDays: 90,
  /** Stalled deal: an open deal has been in its stage for more than this many days. */
  stalledDays: 30,
  /** The sheet shows at most this many flags. */
  maxFlags: 5,
} as const;

/** Titles that make a person a decision-maker for the "No decision-maker known" rule. */
export const DECISION_TITLE =
  /\b(owner|president|ceo|chief executive|cfo|chief financial|controller)\b/i;

export type InsightData = {
  /** Today as an ISO date, in the credit union's time zone. */
  today: string;
  /** A provider's estimate when one was looked up, else the CRM's own figure. */
  revenue: { cents: number; source: string } | null;
  /** The sum of the Tableau column marked as deposits. */
  deposits: { cents: number; source: string } | null;
  industry: { outlook: Outlook; name: string; source: string } | null;
  /** Loans the viewer may see, and loan facts, that have not matured yet. */
  maturities: { label: string; on: string; source: string }[];
  /** The company has an open deal or an open loan the viewer may see. */
  hasWork: boolean;
  /** The date of the latest activity the viewer may see, or null for none. */
  lastActivityOn: string | null;
  openDeals: { name: string; stage: string; daysInStage: number }[];
  officialRm: { id: string; name: string } | null;
  /** The meeting's CRM side (who logged it and whose calendar holds it), when the sheet is for one. */
  meeting: { crmSide: { id: string; name: string }[] } | null;
  people: { title: string | null; dealRoles: string[] }[];
  /**
   * Product holdings by family label (Tableau mapped columns and booked loans the viewer sees),
   * whether one of them is treasury, and whether a treasury deal is open.
   */
  holdings: { held: string[]; treasury: boolean; treasuryDealOpen: boolean; source: string };
};

/** A flag: what to raise, why it fired in numbers, and where the numbers came from. */
export type Insight = { title: string; why: string; source: string };
export type InsightRule = { id: string; run: (data: InsightData) => Insight | null };

export function roomToGrow(data: InsightData): Insight | null {
  const { revenue, deposits } = data;
  if (
    !revenue ||
    !deposits ||
    revenue.cents < deposits.cents * INSIGHT_THRESHOLDS.roomToGrowRatio
  ) {
    return null;
  }
  const elsewhere = compactMoney(revenue.cents - deposits.cents);
  const gap = ` They do about ${elsewhere} of banking elsewhere.`;
  return {
    title: 'Room to grow: ask what banking they do elsewhere',
    why: `Estimated revenue ${compactMoney(revenue.cents)} (${revenue.source}); deposits with us ${compactMoney(deposits.cents)} (${deposits.source}).${gap}`,
    source: `${revenue.source}; ${deposits.source}`,
  };
}

export function industryHeadwinds(data: InsightData): Insight | null {
  const { industry } = data;
  if (industry?.outlook !== 'declining') {
    return null;
  }
  return {
    title: 'Industry headwinds: ask how they are affected and review covenants on existing loans',
    why: `The outlook for ${industry.name} is declining (${industry.source}).`,
    source: industry.source,
  };
}

export function renewalComing(data: InsightData): Insight | null {
  const limit = INSIGHT_THRESHOLDS.renewalDays;
  const soon = data.maturities
    .map((item) => ({ ...item, days: daysBetween(data.today, item.on) }))
    .filter((item) => item.days >= 0 && item.days <= limit)
    .sort((a, b) => a.days - b.days);
  const first = soon[0];
  if (!first) {
    return null;
  }
  const more = soon.length > 1 ? ` ${soon.length - 1} more mature within ${limit} days.` : '';
  return {
    title: 'Renewal coming: raise it before they ask',
    why: `${first.label} matures ${shortDate(first.on)}, in ${first.days} days (${first.source}).${more}`,
    source: first.source,
  };
}

export function stalledDeal(data: InsightData): Insight | null {
  const limit = INSIGHT_THRESHOLDS.stalledDays;
  const stalled = data.openDeals
    .filter((deal) => deal.daysInStage > limit)
    .sort((a, b) => b.daysInStage - a.daysInStage)[0];
  if (!stalled) {
    return null;
  }
  return {
    title: 'Stalled deal: find out what is holding it up',
    why: `"${stalled.name}" has been in ${stalled.stage} for ${stalled.daysInStage} days (more than ${limit}).`,
    source: 'CRM deals',
  };
}

export function goneQuiet(data: InsightData): Insight | null {
  if (!data.hasWork) {
    return null;
  }
  const limit = INSIGHT_THRESHOLDS.quietDays;
  const last = data.lastActivityOn;
  const days = last === null ? null : daysBetween(last, data.today);
  if (days !== null && days <= limit) {
    return null;
  }
  const seen =
    last === null
      ? 'No activity is logged'
      : `The last activity was ${shortDate(last)}, ${days} days ago`;
  return {
    title: 'Gone quiet: reconnect on the open deal or loan',
    why: `${seen} (more than ${limit} days), and the company has an open deal or a loan.`,
    source: 'CRM activity',
  };
}

export function loopInRm(data: InsightData): Insight | null {
  const { officialRm, meeting } = data;
  if (!officialRm || !meeting || meeting.crmSide.some((person) => person.id === officialRm.id)) {
    return null;
  }
  const names = meeting.crmSide.map((person) => person.name).join(', ') || 'no one from the CRM';
  return {
    title: `Loop in the RM: tell ${officialRm.name} about this meeting`,
    why: `${officialRm.name} is the official relationship manager but is not on this meeting (${names}).`,
    source: 'CRM company record and meeting',
  };
}

export function noDecisionMaker(data: InsightData): Insight | null {
  const known = data.people.some(
    (person) =>
      person.dealRoles.includes('decision_maker') || DECISION_TITLE.test(person.title ?? ''),
  );
  if (known) {
    return null;
  }
  const count = data.people.length;
  const who = count === 0 ? 'No people are on file' : `None of the ${count} people on file`;
  return {
    title: 'No decision-maker known: ask who decides',
    why: `${who} has a decision-maker role on a deal or a title of owner, president, CEO, CFO or controller.`,
    source: 'CRM people and deals',
  };
}

export function noTreasury(data: InsightData): Insight | null {
  const { held, treasury, treasuryDealOpen, source } = data.holdings;
  if (held.length === 0 || treasury || treasuryDealOpen) {
    return null;
  }
  return {
    title: 'No treasury products: ask how they collect, pay and move money',
    why: `They hold ${held.join(', ')} with us, but no treasury or cash management product, and no treasury deal is open.`,
    source,
  };
}

/** The rules in their fixed priority: when more than five fire, the later ones are left off. */
export const INSIGHT_RULES: readonly InsightRule[] = [
  { id: 'renewal_coming', run: renewalComing },
  { id: 'room_to_grow', run: roomToGrow },
  { id: 'no_treasury', run: noTreasury },
  { id: 'industry_headwinds', run: industryHeadwinds },
  { id: 'stalled_deal', run: stalledDeal },
  { id: 'loop_in_rm', run: loopInRm },
  { id: 'gone_quiet', run: goneQuiet },
  { id: 'no_decision_maker', run: noDecisionMaker },
];

/** The flags that fire, in priority order, at most five. */
export function insightsFor(data: InsightData): Insight[] {
  return INSIGHT_RULES.flatMap((rule) => rule.run(data) ?? []).slice(
    0,
    INSIGHT_THRESHOLDS.maxFlags,
  );
}
