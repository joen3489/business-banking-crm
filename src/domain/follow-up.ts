import { addDays } from './key-dates.ts';

/** The due-date shortcuts a quick-log form offers, in the order shown. */
export const FOLLOW_UP_CHOICES = [
  ['tomorrow', 'Tomorrow'],
  ['in_3_days', 'In 3 days'],
  ['next_week', 'Next week'],
  ['in_2_weeks', 'In 2 weeks'],
] as const;

export type FollowUpChoice = (typeof FOLLOW_UP_CHOICES)[number][0];

const DAYS_AHEAD: Record<FollowUpChoice, number> = {
  tomorrow: 1,
  in_3_days: 3,
  next_week: 7,
  in_2_weeks: 14,
};

const SATURDAY = 6;
const SUNDAY = 0;

/** The date itself on a weekday; the following Monday on a Saturday or Sunday. */
export function nextBusinessDay(iso: string): string {
  const weekday = new Date(`${iso}T12:00:00Z`).getUTCDay();
  if (weekday === SATURDAY) {
    return addDays(iso, 2);
  }
  return weekday === SUNDAY ? addDays(iso, 1) : iso;
}

/** The due date for a shortcut counted from `today`; a weekend lands on the next Monday. */
export function followUpDue(choice: FollowUpChoice, today: string): string {
  return nextBusinessDay(addDays(today, DAYS_AHEAD[choice]));
}

/** Leading words a subject may already carry: "Meeting: ", "Call: ", "Follow up: ", "Re: ". */
const STACKED_PREFIXES = /^(?:(?:follow[- ]?up|meeting|call|note|re|fwd?)\s*:\s*)+/i;

/**
 * "Follow up: <subject>" for a generated follow-up task, without stacking prefixes: a subject of
 * "Meeting: Cobalt Ridge Machining" gives "Follow up: Cobalt Ridge Machining", never
 * "Follow up: Meeting: …". At most 200 characters.
 */
export function followUpTitle(subject: string): string {
  const trimmed = subject.trim();
  const core = trimmed.replace(STACKED_PREFIXES, '').trim() || trimmed;
  return `Follow up: ${core}`.slice(0, 200);
}
