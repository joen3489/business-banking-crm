/**
 * Mail that carries account or routing numbers, Social Security numbers or a date of birth is
 * never stored. `sensitiveReason` returns a short plain reason, or null when the text is fine.
 */

const BANK_WORDING =
  /\b(?:routing\s*(?:number|no\b|#|transit)|account\s*(?:number|no\b|#)|acct\.?\s*(?:number|no\b|#)|(?:wire|wiring)\s+(?:transfer\s+)?instructions?|aba\s*(?:number|#|routing))/i;

/** Twelve to 17 digits in a row is an account number; 10 and 11 stay phone numbers. */
const BARE_ACCOUNT_NUMBER = /(?<![\d-])\d{12,17}(?![\d-])/;

/** Nine digits, with spaces or hyphens anywhere inside; refused only when the ABA checksum holds. */
const NINE_DIGITS = /(?<!\d)\d(?:[ -]?\d){8}(?!\d)/g;

const BANK_KEYWORD =
  /\b(?:account|acct|a\/c|checking|savings|routing|aba|rtn|member\s*(?:no\b|number|#))/gi;
/** A group of four or more digits, with other digit groups joined by one space or hyphen. */
const DIGIT_RUN = /(?<!\d)(?:\d+[ -])*\d{4,}(?:[ -]\d+)*(?!\d)/g;
const DATE_NUMBERS = /\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g;
const BARE_YEAR = /^(?:19|20)\d{2}$/;

const SSN_SHAPE = /(?<![\d-])\d{3}[-. ]\d{2}[-. ]\d{4}(?![\d-])/;
const SSN_WORDS_WITH_DIGITS =
  /(?:\bssn\b|\bss\s?#|\bsocial(?:\s+security)?\b)(?:\s*(?:number|no\b\.?|#))?[^\d]{0,30}\d{3}[\s.-]?\d{2}[\s.-]?\d{4}(?!\d)/i;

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

/** Unicode dashes become hyphens and non-breaking or odd spaces become plain spaces. */
function normalise(text: string): string {
  return text
    .replace(/[\u2010-\u2015\u2212\uFE63\uFF0D]/g, '-')
    .replace(/[\u00A0\u2007\u202F\u2000-\u200A]/g, ' ');
}

function passesAbaChecksum(digits: string): boolean {
  const weights = [3, 7, 1, 3, 7, 1, 3, 7, 1];
  const total = weights.reduce((sum, weight, index) => sum + weight * Number(digits[index]), 0);
  return total % 10 === 0;
}

function hasRoutingNumber(text: string): boolean {
  return [...text.matchAll(NINE_DIGITS)].some((match) =>
    passesAbaChecksum(match[0].replace(/\D/g, '')),
  );
}

/** Four or more digits within NEAR characters of a bank word, on either side. */
function hasNumberNearBankWord(text: string): boolean {
  const withoutDates = text.replace(DATE_NUMBERS, ' ');
  for (const match of withoutDates.matchAll(BANK_KEYWORD)) {
    const start = Math.max(0, match.index - NEAR);
    const nearby = withoutDates.slice(start, match.index + match[0].length + NEAR);
    const runs = [...nearby.matchAll(DIGIT_RUN)].map((run) => run[0]);
    if (runs.some((run) => !BARE_YEAR.test(run))) {
      return true;
    }
  }
  return false;
}

/** The reason this text may not be stored, or null. Pass the subject and body together. */
export function sensitiveReason(raw: string): string | null {
  const text = normalise(raw);
  if (
    BANK_WORDING.test(text) ||
    BARE_ACCOUNT_NUMBER.test(text) ||
    hasRoutingNumber(text) ||
    hasNumberNearBankWord(text)
  ) {
    return 'account or routing number';
  }
  if (SSN_SHAPE.test(text) || SSN_WORDS_WITH_DIGITS.test(text)) {
    return 'Social Security number';
  }
  return hasBirthDate(text) ? 'date of birth' : null;
}
