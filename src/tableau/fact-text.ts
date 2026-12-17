import { dateText } from '../domain/time-format.ts';
import { formatWholeDollars, parseDollars } from '../money.ts';

const STORED_MONEY = /^-?\$[\d,]+\.\d\d$/;

/**
 * A kept Tableau value as a banker reads it, by the CRM's one rule: a date reads "Oct 30, 2026"
 * and money is whole dollars, except a loan feed's figures, which keep their cents like every loan
 * balance. The stored text is left as synced; comparisons read it, not this.
 */
export function factText(text: string, loanFeed = false): string {
  if (STORED_MONEY.test(text)) {
    if (loanFeed) {
      return text;
    }
    const negative = text.startsWith('-');
    const cents = parseDollars(text.replace('-', ''));
    return Number.isNaN(cents) ? text : formatWholeDollars(negative ? -cents : cents);
  }
  return dateText(text);
}
