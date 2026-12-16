import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { visibleSql } from '../auth/scope.ts';
import { sightOf } from '../auth/sight.ts';
import type { CurrentSession } from '../auth/sessions.ts';
import { cardActionLabel } from './card-wording.ts';
import { html } from './html.ts';
import type { SafeHtml } from './html.ts';
import { icon } from './icons.ts';

export { icon } from './icons.ts';

/** Counts shown as badges beside links: what is waiting on the signed-in user. */
export type NavCounts = { overdueTasks: number };

export function navCounts(db: DatabaseSync, actor: Actor, today: string): NavCounts {
  const visible = visibleSql(sightOf(db, actor), 'tasks', 't');
  const row = db
    .prepare(
      `SELECT count(*) AS n FROM tasks t
       WHERE t.status = 'open' AND t.owner_id = ? AND t.due_on < ? AND ${visible}`,
    )
    .get(actor.id, today) as { n: number };
  return { overdueTasks: row.n };
}

type NavLink = {
  href: string;
  label: string;
  icon: string;
  badge?: keyof NavCounts;
  /** Shown to this role only; the page answers everyone else "No access". */
  only?: 'admin' | 'manager' | 'leader';
};
type NavGroup = {
  label: string;
  links: NavLink[];
  managersOnly?: boolean;
  folded?: boolean;
  /** Folded for bankers; managers and analysts use it daily, so it stays open for them. */
  foldedUnlessManager?: boolean;
  /** On a phone the menu lists this group first for managers and admins. */
  phoneFirstForManagers?: boolean;
};

const link = (href: string, label: string, iconName: string, badge?: keyof NavCounts) => ({
  href,
  label,
  icon: iconName,
  badge,
});

const adminLink = (href: string, label: string, iconName: string): NavLink => ({
  ...link(href, label, iconName),
  only: 'admin',
});

/**
 * Grouped by what a banker is doing. The first screen holds ten links; what is used less often is
 * folded under More. Every link has an icon of its own.
 */
const GROUPS: NavGroup[] = [
  {
    label: '',
    links: [
      link('/', 'Today', 'home'),
      link('/tasks', 'Tasks', 'tasks', 'overdueTasks'),
      link('/meetings', 'Meetings', 'meeting'),
      link('/key-dates', 'Key dates', 'calendar'),
    ],
  },
  {
    label: 'Sales',
    links: [
      link('/pipeline', 'My pipeline', 'funnel'),
      link('/deals', 'Deals', 'briefcase'),
      link('/prospecting', 'Prospecting', 'spark'),
    ],
  },
  {
    label: 'Relationships',
    links: [
      link('/companies', 'Companies', 'building'),
      link('/contacts', 'Contacts', 'people'),
      link('/loans', 'Loans', 'bank'),
    ],
  },
  {
    label: 'Insights',
    foldedUnlessManager: true,
    phoneFirstForManagers: true,
    links: [
      { ...link('/reports/summary', 'Executive summary', 'gauge'), only: 'leader' },
      link('/reports', 'Reports', 'chart'),
      link('/reports/forecast', 'Forecast', 'trend'),
      link('/goals', 'Goals', 'flag'),
    ],
  },
  {
    label: 'More',
    folded: true,
    links: [
      link('/boards', 'Pipeline boards', 'columns'),
      link('/referral-sources', 'Referral sources', 'handshake'),
      link('/members', 'Members', 'shield'),
      link('/activities', 'Activities', 'list'),
      link('/vendors', 'Vendors', 'wallet'),
      link('/events', 'Networking events', 'pin'),
      link('/library', 'Team library', 'folder'),
    ],
  },
  {
    label: 'Settings',
    managersOnly: true,
    folded: true,
    links: [
      link('/admin/users', 'Users', 'sliders'),
      link('/admin/branches', 'Branches', 'sliders'),
      adminLink('/admin/teams', 'Teams', 'sliders'),
      { ...link('/teams', 'Teams', 'sliders'), only: 'manager' },
      link('/admin/pipelines', 'Pipelines', 'sliders'),
      adminLink('/admin/choices', 'Choice lists', 'sliders'),
      adminLink('/admin/custom-fields', 'Custom fields', 'sliders'),
      link('/admin/email-templates', 'Email templates', 'sliders'),
      link('/admin/sequences', 'Sequences', 'sliders'),
      adminLink('/admin/holidays', 'Holidays', 'calendar'),
      adminLink('/admin/events', 'Event settings', 'calendar'),
      adminLink('/admin/library', 'Library settings', 'sliders'),
      adminLink('/admin/imports', 'Imports', 'archive'),
      adminLink('/admin/tableau', 'Tableau', 'chart'),
      adminLink('/admin/enrichment', 'Enrichment', 'chart'),
      adminLink('/admin/audit', 'Audit report', 'list'),
      { ...link('/admin/audit', 'Audit report', 'list'), only: 'manager' },
      adminLink('/admin/access', 'Access', 'sliders'),
      adminLink('/admin/ask-it', 'Ask IT for', 'list'),
    ],
  },
];

/** `leader` is a manager or an admin. */
function visibleTo(only: NonNullable<NavLink['only']>, role: string): boolean {
  return only === 'leader' ? role === 'manager' || role === 'admin' : only === role;
}

/** A link covers its own path and below it; `/` only covers itself. */
function covers(path: string, href: string): boolean {
  return path === href || (href !== '/' && path.startsWith(`${href}/`));
}

/**
 * The one link that is current: of the links covering the path, the most specific. So on
 * /reports/summary, Executive summary is current and Reports is not.
 */
export function currentHref(path: string, hrefs: string[]): string | null {
  const covering = hrefs.filter((href) => covers(path, href));
  return covering.reduce<string | null>(
    (best, href) => (best === null || href.length > best.length ? href : best),
    null,
  );
}

function navLink(item: NavLink, current: string | null, counts: NavCounts | null): SafeHtml {
  const count = item.badge && counts ? counts[item.badge] : 0;
  const badge = count ? html`<span class="badge">${count}</span>` : '';
  const currentAttr = item.href === current ? html` aria-current="page"` : '';
  return html`<a href="${item.href}" ${currentAttr}
    >${icon(item.icon)}<span>${item.label}</span>${badge}</a
  >`;
}

/** A labelled group folds with <details>; it opens when it holds the current page. */
function navGroup(group: NavGroup, current: string | null, counts: NavCounts | null): SafeHtml {
  const links = group.links.map((item) => navLink(item, current, counts));
  if (!group.label) {
    return html`<div class="nav-group">${links}</div>`;
  }
  const holdsCurrent = group.links.some((item) => item.href === current);
  const open = !group.folded || holdsCurrent ? html` open` : '';
  const phoneFirst = group.phoneFirstForManagers ? html` data-phone-first` : '';
  return html`<details class="nav-group" ${open}${phoneFirst}>
    <summary class="nav-label">${group.label}</summary>
    <div class="nav-links">${links}</div>
  </details>`;
}

function isManager(session: CurrentSession): boolean {
  return session.actor.role === 'admin' || session.actor.role === 'manager';
}

export const BRAND = html`<div class="brand">
  <span class="mark" aria-hidden="true">${icon('bank')}</span>
  <span class="brand-name">Business CRM</span>
</div>`;

type Tab = { href: string; label: string; icon: string; badge?: keyof NavCounts };

/** The phone's bottom bar; More opens the same menu as the top Menu button. */
const TABS: Tab[] = [
  { href: '/', label: 'Today', icon: 'home', badge: 'overdueTasks' },
  { href: '/deals', label: 'Deals', icon: 'briefcase' },
  { href: '/contacts', label: 'Contacts', icon: 'people' },
  { href: '/cards/new', label: 'Add a card', icon: 'camera' },
];

function tabBar(path: string, counts: NavCounts | null): SafeHtml {
  const currentTab = currentHref(
    path,
    TABS.map((tab) => tab.href),
  );
  const tabs = TABS.map((tab) => {
    const label = tab.href === '/cards/new' ? cardActionLabel() : tab.label;
    const count = tab.badge && counts ? counts[tab.badge] : 0;
    const badge = count ? html`<span class="badge">${count}</span>` : '';
    const current = tab.href === currentTab ? html` aria-current="page"` : '';
    return html`<a href="${tab.href}" ${current}
      >${icon(tab.icon)}<span>${label}</span>${badge}</a
    >`;
  });
  return html`<nav class="tabbar" aria-label="Quick">
    ${tabs}<label for="nav-toggle" class="tab-more">${icon('list')}<span>More</span></label>
  </nav>`;
}

export function sidebar(session: CurrentSession, path: string, counts: NavCounts | null) {
  const role = session.actor.role;
  const manager = isManager(session);
  const groups = GROUPS.filter((group) => !group.managersOnly || manager).map((group) => ({
    ...group,
    folded: group.folded || (group.foldedUnlessManager && !manager && role !== 'analyst'),
    phoneFirstForManagers: group.phoneFirstForManagers && manager,
    links: group.links.filter((item) => !item.only || visibleTo(item.only, role)),
  }));
  const current = currentHref(
    path,
    groups.flatMap((group) => group.links.map((item) => item.href)),
  );
  // On a phone the nav folds behind Menu; the checkbox toggles it without script.
  return html`<aside class="sidebar">
      <input type="checkbox" id="nav-toggle" class="nav-toggle" />
      <div class="sidebar-head">
        ${BRAND}<label for="nav-toggle" class="nav-toggle-label">Menu</label>
      </div>
      <nav aria-label="Main">
        <label for="nav-toggle" class="nav-close">Close menu</label>
        ${groups.map((group) => navGroup(group, current, counts))}
      </nav>
    </aside>
    ${tabBar(path, counts)}`;
}

const NEW_ITEMS: [href: string, label: string][] = [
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

const ROLE_LABELS: Record<string, string> = {
  admin: 'Admin',
  manager: 'Manager',
  banker: 'Banker',
  analyst: 'Analyst',
};

/** Search, a New menu and the account menu. Menus are <details>, so they need no script. */
export function staffBar(
  session: CurrentSession,
  signOut: SafeHtml | '',
  searchText = '',
  themeChoice: SafeHtml | '' = '',
  recents: string[] = [],
) {
  const settings = isManager(session) ? html`<a href="/admin/users">Settings</a>` : '';
  const digestLink =
    session.actor.role === 'analyst' ? '' : html`<a href="/me/digest">Daily digest</a>`;
  const newMenu =
    session.actor.role === 'analyst'
      ? ''
      : html`<details class="menu">
          <summary class="button">New</summary>
          <div class="menu-items">
            ${NEW_ITEMS.map(([href, label]) => html`<a href="${href}">${label}</a>`)}
          </div>
        </details>`;
  return html`<header class="topbar">
    <form class="search" method="get" action="/search" role="search">
      <input
        type="search"
        name="q"
        value="${searchText}"
        placeholder="Search"
        aria-label="Search"
        list="search-recents"
      />
      <datalist id="search-recents">
        ${recents.map((name) => html`<option value="${name}"></option>`)}
      </datalist>
    </form>
    ${newMenu}
    <details class="menu account">
      <summary aria-label="${`Account for ${session.actor.name}`}">
        <span class="avatar">${session.actor.name.slice(0, 1).toUpperCase()}</span>
        <span class="user-name">${session.actor.name}</span>
      </summary>
      <div class="menu-items">
        <div class="user-role">${ROLE_LABELS[session.actor.role] ?? ''}</div>
        <a href="/me/outlook">Outlook connection</a>
        ${digestLink}
        <a href="/email/templates">My email templates</a>
        <a href="/sequences">My sequences</a>
        ${themeChoice}${settings}${signOut}
      </div>
    </details>
  </header>`;
}
