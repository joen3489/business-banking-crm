/** Where each record's page lives; every module links records through these. */
function pathOf(prefix: string, id: string, suffix = ''): string {
  return `${prefix}/${encodeURIComponent(id)}${suffix}`;
}

export const companyPath = (id: string, suffix = '') => pathOf('/companies', id, suffix);
export const contactPath = (id: string, suffix = '') => pathOf('/contacts', id, suffix);
export const dealPath = (id: string, suffix = '') => pathOf('/deals', id, suffix);
export const loanPath = (id: string, suffix = '') => pathOf('/loans', id, suffix);
export const referralSourcePath = (id: string, suffix = '') =>
  pathOf('/referral-sources', id, suffix);
export const dashboardPath = (id: string, suffix = '') => pathOf('/dashboards', id, suffix);
export const taskPath = (id: string, suffix = '') => pathOf('/tasks', id, suffix);
export const memberPath = (id: string, suffix = '') => pathOf('/members', id, suffix);
export const eventPath = (id: string, suffix = '') => pathOf('/events', id, suffix);
