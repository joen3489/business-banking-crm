/** How a meeting went, in the member's terms: never a credit decision. */
export const MEETING_OUTCOMES = [
  ['moving_ahead', 'Moving ahead'],
  ['needs_time', 'Needs more time'],
  ['not_interested', 'Not interested'],
] as const;

export type MeetingOutcome = (typeof MEETING_OUTCOMES)[number][0];

/** Where saved meeting notes start in an Outlook meeting's body; the calendar sync keeps all that follows. */
export const NOTES_MARK = '\n\nAfter the meeting:\n';

export function outcomeLabel(outcome: string): string {
  return MEETING_OUTCOMES.find(([key]) => key === outcome)?.[1] ?? outcome;
}

/** The outcome line and the typed notes, as they read on the timeline. */
export function noteText(outcome: string | null, notes: string | null): string {
  const lines = [outcome ? `Outcome: ${outcomeLabel(outcome)}` : '', notes ?? ''];
  return lines.filter(Boolean).join('\n\n');
}

/** An Outlook meeting's body with new notes added after the sync's own lines and any earlier notes. */
export function bodyWithNotes(body: string | null, text: string): string {
  const base = body ?? '';
  return base.includes(NOTES_MARK) ? `${base}\n\n${text}` : `${base}${NOTES_MARK}${text}`;
}

/** A refreshed sync body that keeps the notes a banker saved under the old one. */
export function keepNotes(oldBody: string | null, freshBody: string): string {
  const at = (oldBody ?? '').indexOf(NOTES_MARK);
  return at < 0 ? freshBody : `${freshBody}${oldBody!.slice(at)}`;
}

type Keyword = [RegExp, string];

const COMPANY_ROLE_WORDS: Keyword[] = [
  [/\b(cfo|chief financial|finance director|vp finance|treasurer)\b/i, 'cfo'],
  [/\bcontroller\b|\bcomptroller\b/i, 'controller'],
  [/\bbookkeep/i, 'bookkeeper'],
  [/\bcpa\b|\baccountant\b/i, 'outside_cpa'],
  [/\battorney\b|\blawyer\b|\bcounsel\b/i, 'outside_attorney'],
  [/\bvice president\b|\bvp\b/i, 'officer'],
  [/\b(owner|founder|proprietor|president|ceo|chief executive|principal|partner)\b/i, 'owner'],
  [/\b(officer|chief|coo|cto|vice president|vp|director|manager|head of)\b/i, 'officer'],
];

const DEAL_ROLE_OF: Record<string, string> = {
  cfo: 'financial_contact',
  controller: 'financial_contact',
  bookkeeper: 'financial_contact',
  outside_cpa: 'outside_cpa',
  outside_attorney: 'outside_attorney',
  owner: 'decision_maker',
  officer: 'influencer',
};

/** The role at the company a job title names, or "other" when no keyword fits (never "employee"). */
export function companyRoleFromTitle(title: string | null): string {
  return COMPANY_ROLE_WORDS.find(([pattern]) => pattern.test(title ?? ''))?.[1] ?? 'other';
}

/** The role on a deal that goes with a job title. */
export function dealRoleFromTitle(title: string | null): string {
  return DEAL_ROLE_OF[companyRoleFromTitle(title)] ?? 'other';
}
