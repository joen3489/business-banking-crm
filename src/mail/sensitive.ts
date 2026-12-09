/**
 * Mail that carries account or routing numbers, Social Security numbers or a date of birth is
 * never stored. `sensitiveReason` returns a short plain reason, or null when the text is fine.
 */

const BANK_WORDING =
  /\b(?:routing\s*(?:number|no\b|#|transit)|account\s*(?:number|no\b|#)|acct\.?\s*(?:number|no\b|#)|(?:wire|wiring)\s+(?:transfer\s+)?instructions?|aba\s*(?:number|#|routing))/i;

/** Nine digits (a routing number) or 12 to 17 (an account number); 10 and 11 stay phone numbers. */
const BARE_BANK_NUMBER = /(?<![\d-])(?:\d{9}|\d{12,17})(?![\d-])/;

const SSN_SHAPE = /(?<![\d-])\d{3}-\d{2}-\d{4}(?![\d-])/;
const SSN_WORDS_WITH_DIGITS =
  /\b(?:ssn|social\s+security)\b(?:\s*(?:number|no\b\.?|#))?[^\n\d]{0,30}\d{3}[\s-]?\d{2}[\s-]?\d{4}(?!\d)/i;

const BIRTH_KEYWORD = /\b(?:dob|d\.o\.b\.?|date\s+of\s+birth|birth\s?date|born)\b/gi;
const MONTH =
  '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const DATE_SHAPES = [
  /\b\d{1,2}[/.-]\d{1,2}[/.-](?:\d{4}|\d{2})\b/,
  /\b\d{4}-\d{2}-\d{2}\b/,
  new RegExp(`\\b${MONTH}\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s+\\d{4}\\b`, 'i'),
  new RegExp(`\\b\\d{1,2}(?:st|nd|rd|th)?\\s+${MONTH}\\.?,?\\s+\\d{4}\\b`, 'i'),
];
/** A birth keyword counts only with a date this close, on either side. */
const NEAR = 40;

function hasDate(text: string): boolean {
  return DATE_SHAPES.some((shape) => shape.test(text));
}

function hasBirthDate(text: string): boolean {
  for (const match of text.matchAll(BIRTH_KEYWORD)) {
    const start = Math.max(0, match.index - NEAR);
    const end = match.index + match[0].length + NEAR;
    if (hasDate(text.slice(start, end))) {
      return true;
    }
  }
  return false;
}

/** The reason this text may not be stored, or null. */
export function sensitiveReason(text: string): string | null {
  if (BANK_WORDING.test(text) || BARE_BANK_NUMBER.test(text)) {
    return 'account or routing number';
  }
  if (SSN_SHAPE.test(text) || SSN_WORDS_WITH_DIGITS.test(text)) {
    return 'Social Security number';
  }
  return hasBirthDate(text) ? 'date of birth' : null;
}
