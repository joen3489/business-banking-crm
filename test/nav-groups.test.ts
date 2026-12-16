import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sidebar, staffBar } from '../src/http/nav.ts';
import { html } from '../src/http/html.ts';

type Role = 'admin' | 'manager' | 'banker' | 'analyst';

function menu(role: Role, path = '/') {
  const session = {
    actor: { id: 'u', name: 'Pat', role },
    csrfToken: 't',
    tokenHash: null,
  } as unknown as Parameters<typeof sidebar>[0];
  const nav = sidebar(session, path, null).value.split('<nav class="tabbar"')[0] ?? '';
  const account = staffBar(session, html``).value;
  return { nav, account, session };
}

const linksIn = (text: string) =>
  [
    ...text.matchAll(
      /<a href="([^"]+)"[^>]*>\s*<svg[\s\S]*?<path d="([^"]+)"[\s\S]*?<span>([^<]+)<\/span>/g,
    ),
  ].map((match) => ({ href: match[1]!, icon: match[2]!, label: match[3]! }));

/** The links a person sees without opening anything: those outside a folded group. */
function firstScreen(nav: string) {
  const open = nav
    .split('<details')
    .map((part, index) => (index === 0 ? part : part.slice(0, part.indexOf('</details>'))))
    .filter((part, index) => index === 0 || /^\s*class="nav-group"\s+open/.test(part));
  return open.flatMap(linksIn);
}

test('a banker sees about a dozen links on the first screen, with the rest under More', () => {
  const { nav } = menu('banker');
  const labels = firstScreen(nav).map((link) => link.label);
  // Ten before Boards moved to Sales and Members to Relationships (brief B9).
  assert.ok(labels.length <= 12, labels.join(', '));
  for (const label of [
    'Today',
    'Tasks',
    'Meetings',
    'My pipeline',
    'Deals',
    'Companies',
    'Contacts',
    'Loans',
    'Boards',
    'Prospecting lists',
    'Members',
  ]) {
    assert.ok(labels.includes(label), label);
  }
  for (const folded of [
    'Vendors',
    'Events',
    'Team Library',
    'My email templates',
    'My sequences',
  ]) {
    assert.ok(!labels.includes(folded), folded);
  }
  const more = nav.slice(nav.indexOf('>More<'));
  for (const label of ['Vendors', 'Events', 'Team Library']) {
    assert.ok(
      linksIn(more).some((link) => link.label === label),
      label,
    );
  }
  for (const old of ['Networking events', 'Team library', 'Pipeline boards', 'Prospecting']) {
    assert.ok(!linksIn(nav).some((link) => link.label === old), old);
  }
});

test('My email templates and My sequences live in the account menu', () => {
  const { nav, account } = menu('banker');
  assert.match(account, /<a href="\/email\/templates">My email templates<\/a>/);
  assert.match(account, /<a href="\/sequences">My sequences<\/a>/);
  assert.ok(
    !linksIn(nav).some((link) => link.href === '/sequences' || link.href === '/email/templates'),
  );
});

test('every link outside Settings has its own icon, and no label repeats for any role', () => {
  for (const role of ['admin', 'manager', 'banker', 'analyst'] as const) {
    const { nav } = menu(role);
    const settings = nav.indexOf('>Settings<');
    const links = linksIn(settings < 0 ? nav : nav.slice(0, settings));
    const icons = links.map((link) => link.icon);
    assert.equal(
      new Set(icons).size,
      icons.length,
      `${role}: ${links.map((l) => l.label).join(', ')}`,
    );
    const labels = linksIn(nav).map((link) => link.label);
    const hrefs = linksIn(nav).map((link) => link.href);
    assert.equal(
      new Set(labels.filter((label) => label !== 'Teams')).size,
      labels.filter((label) => label !== 'Teams').length,
      role,
    );
    assert.equal(new Set(hrefs).size, hrefs.length, role);
  }
});

test('an admin no longer sees Events or Team library twice', () => {
  const labels = linksIn(menu('admin').nav).map((link) => link.label);
  assert.equal(labels.filter((label) => label === 'Team Library').length, 1);
  assert.equal(
    labels.filter((label) => /events/i.test(label) && !/settings/i.test(label)).length,
    1,
  );
  assert.ok(labels.includes('Event settings'));
  assert.ok(labels.includes('Library settings'));
});

test('managers get Insights open and first on the phone; bankers get it folded and in place', () => {
  const manager = menu('manager').nav;
  assert.match(
    manager,
    /<details class="nav-group"\s+open data-phone-first>\s*<summary class="nav-label">Insights/,
  );
  const banker = menu('banker').nav;
  assert.doesNotMatch(banker, /data-phone-first/);
  assert.match(banker, /<details class="nav-group"\s*>\s*<summary class="nav-label">Insights/);
});

test('only the most specific link is current: Executive summary, not Reports as well', () => {
  const currentIn = (nav: string) =>
    [...nav.matchAll(/<a href="([^"]+)"\s+aria-current="page"/g)].map((match) => match[1]);
  assert.deepEqual(currentIn(menu('manager', '/reports/summary').nav), ['/reports/summary']);
  assert.deepEqual(currentIn(menu('manager', '/reports/forecast').nav), ['/reports/forecast']);
  assert.deepEqual(currentIn(menu('manager', '/reports/pipeline').nav), ['/reports']);
  assert.deepEqual(currentIn(menu('manager', '/reports').nav), ['/reports']);
  assert.deepEqual(currentIn(menu('banker', '/deals/abc').nav), ['/deals']);
});

test('Settings is split into four labeled parts, each holding only what the role may open', () => {
  const admin = menu('admin').nav;
  const settings = admin.slice(admin.indexOf('>Settings<'));
  const sections = [...settings.matchAll(/<p class="nav-section">([^<]+)<\/p>/g)].map(
    (match) => match[1],
  );
  assert.deepEqual(sections, ['People and access', 'Sales setup', 'Outreach', 'Data']);
  const after = (section: string) => settings.slice(settings.indexOf(`>${section}<`));
  assert.match(after('People and access'), /^[^]*?Users[^]*?Audit report[^]*?Sales setup/);
  assert.match(after('Data'), /Imports[^]*Tableau[^]*Enrichment[^]*Ask IT for/);
  const manager = menu('manager').nav;
  const managerSections = [...manager.matchAll(/<p class="nav-section">([^<]+)<\/p>/g)];
  assert.deepEqual(
    managerSections.map((match) => match[1]),
    ['People and access', 'Sales setup', 'Outreach'],
  );
  assert.doesNotMatch(menu('banker').nav, /nav-section/);
});

test('search, New and Today carry an access key, and search says what it finds', () => {
  const { nav, account } = menu('banker');
  assert.match(nav, /<a href="\/"[^>]*accesskey="t"/);
  assert.match(
    account,
    /placeholder="Search companies, contacts, deals, loans, member or loan numbers"/,
  );
  assert.match(account, /accesskey="s"/);
  assert.match(account, /<summary class="button" accesskey="n">New<\/summary>/);
  assert.match(account, /Keyboard: Alt\+S search/);
});

test('the New menu lists recent records above the New items', () => {
  const { session } = menu('banker');
  const recents = {
    names: [],
    links: [{ href: '/companies/c1', title: 'Cobalt Ridge Machining', kind: 'Company' }],
  };
  const bar = staffBar(session, html``, '', '', recents).value;
  const menuHtml = bar.slice(bar.indexOf('new-menu'), bar.indexOf('menu account'));
  assert.match(menuHtml, /Recent<\/p>[^]*Cobalt Ridge Machining[^]*Create<\/p>[^]*Log a call/);
  assert.doesNotMatch(staffBar(session, html``).value, /menu-label/);
});
