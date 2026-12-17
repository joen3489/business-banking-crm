import { html } from './html.ts';
import type { SafeHtml } from './html.ts';
import { icon } from './icons.ts';

/** What the New menu creates, in the order the top bar lists them. */
export const NEW_ITEMS: [href: string, label: string][] = [
  ['/activities/new', 'Log a call or note'],
  ['/relationships/new', 'Relationship'],
  ['/cards/new', 'Business card'],
  ['/deals/new', 'Deal'],
  ['/companies/new', 'Company'],
  ['/contacts/new', 'Contact'],
  ['/tasks/new', 'Task'],
  ['/loans/new', 'Loan'],
  ['/referral-sources/new', 'Referral source'],
];

/** On the phone the card comes first: it is what a banker reaches for after a meeting. */
const PHONE_NEW_ITEMS = [
  ...NEW_ITEMS.filter(([href]) => href === '/cards/new'),
  ...NEW_ITEMS.filter(([href]) => href !== '/cards/new'),
];

type Tab = { href: string; label: string; icon: string; badge?: 'overdueTasks' };

/** The phone's bottom bar links; "+" (New) and More follow them. Analysts, who create nothing, get Tasks. */
const TABS: Tab[] = [
  { href: '/', label: 'Today', icon: 'home', badge: 'overdueTasks' },
  { href: '/deals', label: 'Deals', icon: 'briefcase' },
  { href: '/contacts', label: 'Contacts', icon: 'people' },
];

const ANALYST_TAB: Tab = { href: '/tasks', label: 'Tasks', icon: 'tasks' };

export function tabHrefs(role: string): string[] {
  return tabsFor(role).map((tab) => tab.href);
}

function tabsFor(role: string): Tab[] {
  return role === 'analyst' ? [...TABS, ANALYST_TAB] : TABS;
}

/** "+": the New menu as a sheet above the bar, a `<details>`, so it needs no script. */
function newTab(): SafeHtml {
  return html`<details class="tab-new">
    <summary>${icon('plus')}<span>New</span></summary>
    <div class="tab-new-items" role="group" aria-label="Create">
      ${PHONE_NEW_ITEMS.map(([href, label]) => html`<a href="${href}">${label}</a>`)}
    </div>
  </details>`;
}

/** The phone's bottom bar; More opens the same menu as the top Menu button. */
export function tabBar(role: string, currentTab: string | null, overdue: number): SafeHtml {
  const tabs = tabsFor(role).map((tab) => {
    const count = tab.badge ? overdue : 0;
    const badge = count ? html`<span class="badge">${count}</span>` : '';
    const current = tab.href === currentTab ? html` aria-current="page"` : '';
    return html`<a href="${tab.href}" ${current}
      >${icon(tab.icon)}<span>${tab.label}</span>${badge}</a
    >`;
  });
  return html`<nav class="tabbar" aria-label="Quick">
    ${tabs}${role === 'analyst' ? '' : newTab()}<label for="nav-toggle" class="tab-more"
      >${icon('list')}<span>More</span></label
    >
  </nav>`;
}
