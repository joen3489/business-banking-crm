import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../auth/actor.ts';
import { visibleSql } from '../auth/scope.ts';
import { sightOf } from '../auth/sight.ts';
import type { CurrentSession } from '../auth/sessions.ts';
import { cardActionLabel } from './card-wording.ts';
import { html } from './html.ts';
import type { SafeHtml } from './html.ts';
import { icon } from './icons.ts';
import type { RecentLink, Recents } from './recents.ts';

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
  /** A sub-heading inside the group: Settings is split into four. */
  section?: string;
  /** A keyboard jump with no script (Alt plus the key). */
  accessKey?: string;
  /** Other words search's "Go to" group finds the link by. */
  also?: string;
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

/** Settings links under one sub-heading. */
const inSection = (section: string, links: NavLink[]): NavLink[] =>
  links.map((item) => ({ ...item, section }));

const SETTINGS: NavLink[] = [
  ...inSection('People and access', [
    link('/admin/users', 'Users', 'people'),
    adminLink('/admin/teams', 'Teams', 'sliders'),
    { ...link('/teams', 'Teams', 'sliders'), only: 'manager' },
    link('/admin/branches', 'Branches', 'building'),
    adminLink('/admin/access', 'Access', 'key'),
    adminLink('/admin/access-review', 'Access review', 'shield'),
    adminLink('/admin/audit', 'Audit report', 'list'),
    { ...link('/admin/audit', 'Audit report', 'list'), only: 'manager' },
  ]),
  ...inSection('Sales setup', [
    link('/admin/pipelines', 'Pipelines', 'funnel'),
    link('/admin/products', 'Products', 'wallet'),
    link('/admin/loans', 'Loan settings', 'calendar'),
    adminLink('/admin/concentration', 'Concentration limits', 'sliders'),
    adminLink('/admin/relationship-tiers', 'Relationship tiers', 'people'),
    adminLink('/admin/choices', 'Choice lists', 'sliders'),
    adminLink('/admin/custom-fields', 'Custom fields', 'sliders'),
    adminLink('/admin/holidays', 'Holidays', 'calendar'),
    adminLink('/admin/events', 'Event settings', 'pin'),
  ]),
  ...inSection('Outreach', [
    link('/admin/email-templates', 'Email templates', 'mail'),
    link('/admin/sequences', 'Sequences', 'inbox'),
    adminLink('/admin/library', 'Library settings', 'folder'),
  ]),
  ...inSection('Data', [
    adminLink('/admin/imports', 'Imports', 'archive'),
    adminLink('/admin/tableau', 'Tableau', 'chart'),
    adminLink('/admin/enrichment', 'Enrichment', 'spark'),
    adminLink('/admin/ask-it', 'Ask IT for', 'file'),
  ]),
];

/**
 * Grouped by what a banker is doing; each label matches the title of the page it opens. What is
 * used less often is folded under More. Every link has an icon of its own.
 */
const GROUPS: NavGroup[] = [
  {
    label: '',
    links: [
      { ...link('/', 'Today', 'home'), accessKey: 't' },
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
      { ...link('/boards', 'Boards', 'columns'), also: 'pipeline boards kanban' },
      { ...link('/prospecting', 'Prospecting lists', 'spark'), also: 'prospects' },
    ],
  },
  {
    label: 'Relationships',
    links: [
      link('/companies', 'Companies', 'building'),
      link('/contacts', 'Contacts', 'people'),
      link('/loans', 'Loans', 'bank'),
      { ...link('/members', 'Members', 'shield'), also: 'memberships' },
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
      link('/referral-sources', 'Referral sources', 'handshake'),
      link('/activities', 'Activities', 'list'),
      link('/vendors', 'Vendors', 'wallet'),
      { ...link('/events', 'Events', 'pin'), also: 'networking' },
      link('/library', 'Team Library', 'folder'),
    ],
  },
  { label: 'Settings', managersOnly: true, folded: true, links: SETTINGS },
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
  const key = item.accessKey ? html` accesskey="${item.accessKey}"` : '';
  return html`<a href="${item.href}" ${currentAttr}${key}
    >${icon(item.icon)}<span>${item.label}</span>${badge}</a
  >`;
}

/** The group's links, with a sub-heading wherever the section changes. */
function sectionedLinks(group: NavGroup, current: string | null, counts: NavCounts | null) {
  return group.links.map((item, index) => {
    const heading =
      item.section && item.section !== group.links[index - 1]?.section
        ? html`<p class="nav-section">${item.section}</p>`
        : '';
    return html`${heading}${navLink(item, current, counts)}`;
  });
}

/** A labelled group folds with <details>; it opens when it holds the current page. */
function navGroup(group: NavGroup, current: string | null, counts: NavCounts | null): SafeHtml {
  const links = sectionedLinks(group, current, counts);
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

/** The groups and links this role is shown. */
function groupsFor(role: string): NavGroup[] {
  const manager = role === 'admin' || role === 'manager';
  return GROUPS.filter((group) => !group.managersOnly || manager).map((group) => ({
    ...group,
    folded: group.folded || (group.foldedUnlessManager && !manager && role !== 'analyst'),
    phoneFirstForManagers: group.phoneFirstForManagers && manager,
    links: group.links.filter((item) => !item.only || visibleTo(item.only, role)),
  }));
}

/** Every page in this role's menu, with the group it sits in, for search's "Go to" group. */
export function navPagesFor(role: string): { href: string; label: string; words: string }[] {
  return groupsFor(role).flatMap((group) =>
    group.links.map((item) => ({
      href: item.href,
      label: item.label,
      words: [item.label, item.also, item.section].filter(Boolean).join(' '),
    })),
  );
}

export function sidebar(session: CurrentSession, path: string, counts: NavCounts | null) {
  const groups = groupsFor(session.actor.role);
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

/** How many recent records the New menu lists; the search page lists all ten. */
const MENU_RECENTS = 5;

export const SEARCH_PLACEHOLDER =
  'Search companies, contacts, deals, loans, member or loan numbers';

/**
 * Groups of record links above the New items. Recent is the only one today; a Starred group goes
 * above it, in the same shape.
 */
function newMenu(links: RecentLink[]): SafeHtml {
  const groups = [{ label: 'Recent', links: links.slice(0, MENU_RECENTS) }].filter(
    (group) => group.links.length > 0,
  );
  const shortcuts = groups.map(
    (group) =>
      html`<p class="menu-label">${group.label}</p>
        ${group.links.map(
          (item) =>
            html`<a href="${item.href}">${item.title} <span class="muted">${item.kind}</span></a>`,
        )}`,
  );
  const createLabel = groups.length > 0 ? html`<p class="menu-label">Create</p>` : '';
  return html`<details class="menu new-menu">
    <summary class="button" accesskey="n">New</summary>
    <div class="menu-items">
      ${shortcuts}${createLabel}
      ${NEW_ITEMS.map(([href, label]) => html`<a href="${href}">${label}</a>`)}
    </div>
  </details>`;
}

const KEYS_NOTE = html`<p class="menu-note">
  Keyboard: Alt+S search, Alt+N new, Alt+T Today (Control+Option on a Mac)
</p>`;

/** Search, a New menu and the account menu. Menus are <details>, so they need no script. */
export function staffBar(
  session: CurrentSession,
  signOut: SafeHtml | '',
  searchText = '',
  themeChoice: SafeHtml | '' = '',
  recents: Recents = { names: [], links: [] },
) {
  const settings = isManager(session) ? html`<a href="/admin/users">Settings</a>` : '';
  const digestLink =
    session.actor.role === 'analyst' ? '' : html`<a href="/me/digest">Daily digest</a>`;
  return html`<header class="topbar">
    <form class="search" method="get" action="/search" role="search">
      <input
        type="search"
        name="q"
        value="${searchText}"
        placeholder="${SEARCH_PLACEHOLDER}"
        aria-label="Search"
        accesskey="s"
        list="search-recents"
      />
      <datalist id="search-recents">
        ${recents.names.map((name) => html`<option value="${name}"></option>`)}
      </datalist>
    </form>
    ${session.actor.role === 'analyst' ? '' : newMenu(recents.links)}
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
        ${themeChoice}${settings}${KEYS_NOTE}${signOut}
      </div>
    </details>
  </header>`;
}
