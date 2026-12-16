import { companyPath, contactPath, dealPath, loanPath, referralSourcePath } from '../paths.ts';
import type { CrumbParent } from './record-layout.ts';
import type { TaskListRow } from './task-data.ts';

type Candidate = {
  id: string | null;
  name: string | null;
  list: string;
  href: string;
  path: (id: string) => string;
};

/**
 * The record a task hangs from, for its breadcrumb: its deal, else its loan, company, contact or
 * referral source. The task query blanks a deal or loan the viewer cannot see, so a hidden one is
 * skipped here and never named.
 */
export function taskParent(task: TaskListRow): CrumbParent | null {
  const loanName = task.loan_id ? `Loan ${task.loan_number ?? ''}`.trim() : null;
  const candidates: Candidate[] = [
    { id: task.deal_id, name: task.deal_name, list: 'Deals', href: '/deals', path: dealPath },
    { id: task.loan_id, name: loanName, list: 'Loans', href: '/loans', path: loanPath },
    {
      id: task.company_id,
      name: task.company_name,
      list: 'Companies',
      href: '/companies',
      path: companyPath,
    },
    {
      id: task.contact_id,
      name: task.contact_name,
      list: 'Contacts',
      href: '/contacts',
      path: contactPath,
    },
    {
      id: task.referral_source_id,
      name: task.referral_source_name,
      list: 'Referral sources',
      href: '/referral-sources',
      path: referralSourcePath,
    },
  ];
  const found = candidates.find((candidate) => candidate.id && candidate.name);
  if (!found?.id || !found.name) {
    return null;
  }
  return {
    collection: { label: found.list, href: found.href },
    record: { label: found.name, href: found.path(found.id) },
  };
}
