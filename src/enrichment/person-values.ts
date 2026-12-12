/**
 * Consumer mailbox domains. A person's work email at one of these is a personal address that
 * Apollo marked verified; it is never kept as a work email.
 */
export const FREE_MAIL_DOMAINS: ReadonlySet<string> = new Set([
  'gmail.com',
  'googlemail.com',
  'yahoo.com',
  'ymail.com',
  'rocketmail.com',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'msn.com',
  'aol.com',
  'icloud.com',
  'me.com',
  'mac.com',
  'proton.me',
  'protonmail.com',
  'gmx.com',
  'gmx.net',
  'mail.com',
  'yandex.com',
  'zoho.com',
  'comcast.net',
  'att.net',
  'verizon.net',
  'sbcglobal.net',
  'bellsouth.net',
  'cox.net',
  'charter.net',
]);

function hostOf(email: string): string {
  return email
    .slice(email.lastIndexOf('@') + 1)
    .trim()
    .toLowerCase();
}

/**
 * The work email to keep, or null. A free-mail address is dropped. When the company has a website
 * domain the address must be at that domain or one of its subdomains; with no domain, any address
 * that is not free mail is accepted.
 */
export function workEmailOf(email: string | null, companyDomain: string | null): string | null {
  if (!email) {
    return null;
  }
  const host = hostOf(email);
  if (!host || FREE_MAIL_DOMAINS.has(host)) {
    return null;
  }
  if (companyDomain && host !== companyDomain && !host.endsWith(`.${companyDomain}`)) {
    return null;
  }
  return email;
}

/** A LinkedIn address is kept only as an https link on linkedin.com or one of its subdomains. */
export function linkedinOf(address: string): string {
  try {
    const url = new URL(address);
    const host = url.hostname.toLowerCase();
    const onLinkedin = host === 'linkedin.com' || host.endsWith('.linkedin.com');
    return url.protocol === 'https:' && onLinkedin && !url.username && !url.password ? address : '';
  } catch {
    return '';
  }
}
