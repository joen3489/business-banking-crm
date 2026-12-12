import { dateText, weekdayDateText } from '../domain/time-format.ts';
import { formatWholeDollars } from '../money.ts';
import type { Summary } from '../reports/summary.ts';
import { dealPath } from '../http/paths.ts';
import { SUMMARY_PATH } from '../http/pages/summary.ts';
import { NOTHING_TODAY } from './content.ts';
import type { Digest } from './content.ts';

const linkOf = (origin: string, path: string) => `${origin.replace(/\/+$/, '')}${path}`;

export type Message = { subject: string; text: string };

/** The plain text body: one line per item, each followed by its CRM address. */
export function digestMessage(digest: Digest, origin: string, today: string): Message {
  const blocks = digest.sections.map((section) => {
    const lines = section.items.map((item) => `- ${item.text}\n  ${linkOf(origin, item.path)}`);
    const more = section.more > 0 ? [`- and ${section.more} more`] : [];
    return [`${section.title}`, ...lines, ...more].join('\n');
  });
  const body = blocks.length > 0 ? blocks.join('\n\n') : NOTHING_TODAY;
  return {
    subject: `Your CRM digest for ${weekdayDateText(today)}`,
    text: `${body}\n\nOpen Today: ${linkOf(origin, '/')}\nTurn this email off: ${linkOf(origin, '/me/digest')}`,
  };
}

function dollars(cents: number): string {
  return formatWholeDollars(cents);
}

/** The Monday leaders' email: the quarter's figures and the top open deals, no charts. */
export function summaryMessage(summary: Summary, origin: string, today: string): Message {
  const { totals, goal } = summary;
  const figures = [
    `${summary.scopeName}, ${summary.quarter.label}`,
    `Goal: ${goal === null ? 'none set' : dollars(goal)}`,
    `Closed this quarter: ${dollars(totals.won)}`,
    `Commit: ${dollars(totals.commit)}`,
    `Pipeline: ${dollars(totals.pipeline)}`,
    `Stuck deals: ${summary.stuck}`,
    `Won this month: ${summary.won.count} deals, ${dollars(summary.won.cents)}`,
    `Lost this month: ${summary.lost.count} deals, ${dollars(summary.lost.cents)}`,
  ];
  const deals = summary.topDeals.map((deal, index) => {
    const amount = deal.amount_cents === null ? 'no amount' : dollars(deal.amount_cents);
    const close = deal.expected_close_on ? `, close ${dateText(deal.expected_close_on)}` : '';
    const owner = deal.owner_name ?? 'Unassigned';
    return `${index + 1}. ${deal.name}, ${deal.company_name} (${owner}, ${deal.stage_name}, ${amount}${close})\n   ${linkOf(origin, dealPath(deal.id))}`;
  });
  const top = deals.length > 0 ? deals.join('\n') : 'No open deals.';
  return {
    subject: `Executive summary for the week of ${weekdayDateText(today)}`,
    text: `${figures.join('\n')}\n\nTop 10 open deals\n${top}\n\nThe full page: ${linkOf(origin, SUMMARY_PATH)}\nTurn this email off: ${linkOf(origin, '/me/digest')}`,
  };
}
