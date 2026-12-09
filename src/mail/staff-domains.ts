const DOMAIN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

/**
 * The credit union's own email domains, from `CRM_STAFF_EMAIL_DOMAINS` (comma-separated). Mail
 * sync never matches an address on these. Required in entra mode.
 */
export function loadStaffDomains(env: Record<string, string | undefined>): string[] {
  const domains = (env.CRM_STAFF_EMAIL_DOMAINS ?? '')
    .split(',')
    .map((domain) => domain.trim().toLowerCase().replace(/^@/, ''))
    .filter(Boolean);
  if (!domains.length) {
    throw new Error('CRM_STAFF_EMAIL_DOMAINS is required in entra mode (comma-separated domains)');
  }
  const bad = domains.find((domain) => !DOMAIN.test(domain));
  if (bad) {
    throw new Error(`CRM_STAFF_EMAIL_DOMAINS has an invalid domain: ${bad}`);
  }
  return [...new Set(domains)];
}
