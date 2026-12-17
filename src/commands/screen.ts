import { sensitiveReason } from '../domain/sensitive.ts';
import { AppError } from '../errors.ts';
import { fieldLabel, lowerFirst } from './messages.ts';

/**
 * Commands whose text is not typed by a person, or that run their own screen and skip the item
 * instead of refusing it (mail and calendar storage, the email log). The three internal Tableau
 * commands carry rows the sync already sanitized. Every other Tableau command is screened, except
 * that a feed's report and column names (which may say "account number") are not prose.
 */
const OWN_SCREEN =
  /^(?:mail|calendar|email)\.|^tableau\.(?:startRun|applyRows|finishRun)$|^enrichment\.(?:applyLookup|applyIndustry|applyPeople)$/;
const FEED_COMMAND = /^tableauFeed\./;
/** Names of Tableau reports and columns, chosen from the report itself, never typed text. */
const REPORT_NAME_KEY =
  /^(?:keyColumn|rmColumn|linkColumn|source|field|viewName|viewPath|workbookName)$/;

/**
 * The explicit allow-list of values that are identifiers, addresses or links, not prose. A value is
 * skipped only when its key is listed here and the value has that shape; anything else under any
 * key name is screened. Loan numbers may run long and are stored by design.
 */
const STRUCTURAL: [key: RegExp, shape: RegExp][] = [
  [/^(?:email|\w+Email)$/, /^[^\s@]+@[^\s@]+$/],
  [/^\w*Url$/, /^https?:\/\/\S+$/],
  [/^(?:driveId|itemId|siteId|parentId|messageId|eventId|graphId)$/, /^[\w!.:,=+/-]+$/],
  [/^loanNumber$/, /^[\w-]+$/],
];
/** A record id, alone or in a list, is never a number a person typed. */
const WHOLE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isStructural(key: string, value: string): boolean {
  return (
    WHOLE_UUID.test(value) ||
    STRUCTURAL.some(([name, shape]) => name.test(key) && shape.test(value))
  );
}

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
  // A whole sentence about the field: the banner shows it as "Notes: this looks like ...".
  const text = `This looks like ${found}. Remove it; the CRM never stores it.`;
  return new AppError(400, `${label}: ${lowerFirst(text)}`, undefined, [{ path: key, text }]);
}

function screenText(key: string, value: string, names: RegExp | null): void {
  if (isStructural(key, value) || names?.test(key)) {
    return;
  }
  const reason = sensitiveReason(value.replace(UUID, ' '));
  if (reason) {
    throw refusal(key, reason);
  }
}

function screenValue(key: string, value: unknown, depth: number, names: RegExp | null): void {
  if (typeof value === 'string') {
    screenText(key, value, names);
  } else if (depth < MAX_DEPTH && Array.isArray(value)) {
    value.forEach((item) => screenValue(key, item, depth + 1, names));
  } else if (depth < MAX_DEPTH && value !== null && typeof value === 'object') {
    for (const [name, item] of Object.entries(value)) {
      screenValue(name, item, depth + 1, names);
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
    screenValue('', input, 0, FEED_COMMAND.test(command) ? REPORT_NAME_KEY : null);
  }
}
