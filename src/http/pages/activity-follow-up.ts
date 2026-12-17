import { followUpTitle } from '../../domain/follow-up.ts';
import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import type { CrumbParent } from './record-layout.ts';
import type { LinkedRecord } from './timeline-links.ts';

/**
 * The record an activity hangs from in its crumb: its deal, else its company or contact. The links
 * come from `linkedRecords`, which already leaves out a deal or loan the viewer cannot see.
 */
export function activityParent(links: LinkedRecord[]): CrumbParent | null {
  const found = (['dealId', 'companyId', 'contactId'] as const)
    .map((key) => links.find((link) => link.key === key))
    .find(Boolean);
  if (!found) {
    return null;
  }
  return {
    collection: { label: 'Activities', href: '/activities' },
    record: { label: found.name, href: found.path },
  };
}

const TASK_FIELDS = ['dealId', 'loanId', 'companyId', 'contactId'] as const;

/**
 * "Add a follow-up task": the new-task form titled "Follow up: <subject>", linked to the same
 * records the activity is (one of each kind), returning to the activity once created.
 */
export function followUpLink(
  activityPath: string,
  subject: string,
  links: LinkedRecord[],
): SafeHtml {
  const query = new URLSearchParams({ title: followUpTitle(subject) });
  for (const key of TASK_FIELDS) {
    const link = links.find((entry) => entry.key === key);
    if (link) {
      query.set(key, link.recordId);
    }
  }
  query.set('returnTo', activityPath);
  return html`<a class="button small" href="/tasks/new?${query.toString()}"
    >Add a follow-up task</a
  >`;
}
