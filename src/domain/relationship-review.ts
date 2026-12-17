import { addMonths } from '../dates.ts';

/** Every relationship review is logged as a note whose subject starts with this. */
export const REVIEW_SUBJECT = 'Relationship review';

/** Months between one relationship review and the next. */
export const REVIEW_CYCLE_MONTHS = 12;

/**
 * The date a saved review moves the next one to: twelve months after the review that was due, so
 * the yearly cycle keeps its place; when that is not after today, twelve months from today.
 */
export function nextReviewAfter(dueOn: string | null, today: string): string {
  const moved = dueOn ? addMonths(dueOn, REVIEW_CYCLE_MONTHS) : null;
  return moved && moved > today ? moved : addMonths(today, REVIEW_CYCLE_MONTHS);
}
