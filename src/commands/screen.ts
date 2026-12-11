import { sensitiveReason } from '../domain/sensitive.ts';
import { AppError } from '../errors.ts';
import { fieldLabel } from './messages.ts';

/**
 * Commands whose text is not typed by a person, or that run their own screen and skip the item
 * instead of refusing it (mail and calendar storage, the email log). Tableau commands carry report
 * column names, which may say "account number", and rows already sanitized by the sync; the feed
 * commands screen the names and labels an admin types themselves.
 */
const OWN_SCREEN = /^(?:mail|calendar|email|tableau[A-Za-z]*)\./;

/** Values that are identifiers, addresses or links, not prose: loan numbers may run long. */
const STRUCTURAL_KEY = /(?:^id$|Ids?$|^email$|Email$|Url$|^loanNumber$)/;
const MAX_DEPTH = 6;
/** Record ids pasted into text are not numbers a person typed. */
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

const PLAIN_REASON: Record<string, string> = {
  'account or routing number': 'an account or routing number',
  'Social Security number': 'a Social Security number',
  'date of birth': 'a date of birth',
};

function refusal(key: string, reason: string): AppError {
  const label = fieldLabel([key]);
  const found = PLAIN_REASON[reason] ?? reason;
  const text = `This looks like ${found}. Remove it; the CRM never stores it.`;
  return new AppError(400, `${label}: ${text}`, undefined, [{ path: key, text }]);
}

function screenValue(key: string, value: unknown, depth: number): void {
  if (typeof value === 'string') {
    const reason = STRUCTURAL_KEY.test(key) ? null : sensitiveReason(value.replace(UUID, ' '));
    if (reason) {
      throw refusal(key, reason);
    }
  } else if (depth < MAX_DEPTH && Array.isArray(value)) {
    value.forEach((item) => screenValue(key, item, depth + 1));
  } else if (depth < MAX_DEPTH && value !== null && typeof value === 'object') {
    for (const [name, item] of Object.entries(value)) {
      screenValue(name, item, depth + 1);
    }
  }
}

/**
 * Refuses (400) any command whose parsed input holds an account, routing or Social Security number
 * or a date of birth in a text field, so free text typed into any form, import or API call is never
 * stored. Custom text values reach this screen through `customValue.set` and the create forms.
 */
export function screenInput(command: string, input: unknown): void {
  if (!OWN_SCREEN.test(command)) {
    screenValue('', input, 0);
  }
}
