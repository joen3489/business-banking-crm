/**
 * How names, emails and phones are compared. Contact entry, mail matching and concept intake all
 * use these, so a value stored by one is found by the others. Nothing is ever merged on a match.
 */

/** Lowercased, accents removed, punctuation and runs of spaces collapsed: for duplicate listing. */
export function normalizeName(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Trimmed and lowercased. Plus addressing is kept: it is a different address. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Digits only; a leading US country code 1 on an 11-digit number is dropped. */
export function normalizePhone(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  return digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isEmail(value: string): boolean {
  return EMAIL.test(value.trim());
}

/** The domain of an email address, lowercased. */
export function emailDomain(email: string): string {
  return normalizeEmail(email).split('@')[1] ?? '';
}
