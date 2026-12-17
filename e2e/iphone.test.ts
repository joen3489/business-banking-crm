/** The CRM on an iPhone 17: the tab bar, a deal, a call, a card, the board, and a crawl of the main pages. */
import { strict as assert } from 'node:assert';
import type { Page } from 'playwright';
import { IPHONE_17, expect, journey } from './support.ts';

/** No sideways page scroll, and no field small enough to make Safari zoom in when it is focused. */
async function assertFits(page: Page, where: string): Promise<void> {
  const facts = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
    small: [...document.querySelectorAll('input, select, textarea')]
      .filter((field) => {
        const kind = (field as HTMLInputElement).type;
        return !['hidden', 'checkbox', 'radio'].includes(kind);
      })
      .filter((field) => parseFloat(getComputedStyle(field).fontSize) < 16)
      .map((field) => (field as HTMLInputElement).name || field.tagName),
  }));
  assert.ok(facts.scrollWidth <= facts.innerWidth, `${where} scrolls sideways`);
  assert.deepEqual(facts.small, [], `${where} has fields under 16px`);
}

/** The tab bar sits below the last thing on the page once scrolled to the end. */
async function assertTabBarClear(page: Page, where: string): Promise<void> {
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  const gap = await page.evaluate(() => {
    const bar = document.querySelector('nav.tabbar')?.getBoundingClientRect();
    const lastPart = [...document.querySelectorAll('main > *:not(script)')]
      .map((element) => element.getBoundingClientRect())
      .filter((box) => box.height > 0)
      .pop();
    return bar && lastPart ? bar.top - lastPart.bottom : -1;
  });
  assert.ok(gap >= 0, `${where}: the tab bar covers the end of the page`);
}

/** The first list row starts above the tab bar, so no filter form buries the list. */
async function assertFirstRowVisible(page: Page, where: string): Promise<void> {
  const room = await page.evaluate(() => {
    const row = document.querySelector('main tbody tr')?.getBoundingClientRect();
    const bar = document.querySelector('nav.tabbar')?.getBoundingClientRect();
    return row && bar ? bar.top - row.top : -1;
  });
  assert.ok(room > 40, `${where}: the first row is not on the first screen`);
}

async function assertOneRowHeader(page: Page, where: string): Promise<void> {
  const box = await page.locator('header.topbar').boundingBox();
  assert.ok(box !== null && box.height < 72, `${where}: the header takes more than one row`);
}

journey('iPhone 17: folded filters, one-row header, photo-first card page (Priya)', async (env) => {
  const { page, assertClean } = await env.signInAs('Priya Nair', IPHONE_17);
  for (const path of ['/', '/deals', '/contacts', '/tasks']) {
    await page.goto(`${env.origin}${path}`);
    await assertOneRowHeader(page, path);
    if (path !== '/') {
      await assertFirstRowVisible(page, path);
    }
  }
  await page.goto(`${env.origin}/deals`);
  const summary = page.locator('details.filter-fold > summary').first();
  await expect(summary).toBeVisible();
  await summary.click();
  const search = page.locator('form.filters input[name="q"]');
  await expect(search).toBeVisible();
  await search.fill('Larkspur');
  await page.locator('form.filters').getByRole('button', { name: 'Filter' }).click();
  await expect(page.getByRole('link', { name: 'Larkspur Dental Group Term loan' })).toBeVisible();
  assert.match(await summary.innerText(), /^Filters · \d+ on$/);
  assert.equal(await page.locator('form.filters').isVisible(), false);
  await assertFirstRowVisible(page, 'filtered deals');

  await page.goto(`${env.origin}/cards/new`);
  const first = await page.evaluate(() => {
    const control = document.querySelector(
      'main form input:not([type="hidden"]), main form select, main form textarea, main form button',
    );
    const box = document.querySelector('.photo-button')?.getBoundingClientRect();
    return { name: control?.getAttribute('name'), bottom: box?.bottom ?? 0, top: box?.top ?? 0 };
  });
  assert.equal(first.name, 'photo');
  assert.ok(first.top > 0 && first.bottom < 874 - 56, 'the photo button is on the first screen');
  assertClean();
});

journey('iPhone 17: tab bar, deal, call, card, board (Priya)', async (env) => {
  const { page, assertClean } = await env.signInAs('Priya Nair', IPHONE_17);
  await expect(page.getByRole('heading', { name: 'Today', level: 1 })).toBeVisible();
  await assertFits(page, 'Today');

  const touchIcon = await page.request.get(`${env.origin}/apple-touch-icon.png`);
  assert.equal(touchIcon.status(), 200);
  const manifest = await page.request.get(`${env.origin}/manifest.webmanifest`);
  assert.equal((await manifest.json()).display, 'standalone');

  const tabs = page.getByRole('navigation', { name: 'Quick' });
  await expect(tabs).toBeVisible();
  await tabs.getByRole('link', { name: 'Deals' }).click();
  await expect(page.getByRole('heading', { name: 'Deals', level: 1 })).toBeVisible();
  assert.equal(
    await tabs.getByRole('link', { name: 'Deals' }).getAttribute('aria-current'),
    'page',
  );
  await assertFits(page, 'Deals');
  await assertTabBarClear(page, 'Deals');

  await page.getByRole('link', { name: 'Larkspur Dental Group Term loan' }).click();
  await expect(page.getByRole('heading', { level: 1, name: /Larkspur/ })).toBeVisible();
  await assertFits(page, 'a deal');
  await page.getByRole('link', { name: 'Log a call' }).click();
  const callForm = page.locator('form[action="/activities/log/call"]');
  await callForm.locator('input[name="subject"]').fill('Phone check-in');
  await callForm.getByRole('button', { name: 'Log call' }).click();
  await expect(page.getByText('Phone check-in', { exact: true })).toBeVisible();
  await assertFits(page, 'the deal after a call');
  await assertTabBarClear(page, 'a deal');

  await tabs.locator('summary', { hasText: 'New' }).click();
  await tabs.getByRole('link', { name: 'Business card' }).click();
  await expect(page.getByRole('heading', { name: 'Add a business card', level: 1 })).toBeVisible();
  await assertFits(page, 'Scan a card');
  await page.getByRole('link', { name: 'Try a sample card' }).click();
  await page.getByRole('button', { name: 'Read card' }).click();
  await expect(page.getByRole('heading', { name: 'Review the card', level: 1 })).toBeVisible();
  await assertFits(page, 'the card review');
  await page.getByRole('button', { name: 'Save card' }).click();
  await expect(page.getByRole('heading', { name: 'Wes Hartigan', level: 1 })).toBeVisible();
  await assertFits(page, 'the saved contact');
  const mail = page.locator('a[href^="mailto:wes.hartigan"]');
  await expect(mail).toBeAttached();
  await expect(page.locator('a[href^="tel:"]')).toBeAttached();

  await tabs.getByText('More').click();
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Boards', exact: true })
    .click();
  await expect(page.getByRole('heading', { name: 'Boards', level: 1 })).toBeVisible();
  await assertFits(page, 'the board');
  const column = await page.locator('.board-column').first().boundingBox();
  assert.ok(column !== null && column.width > 300, 'a board column fills most of the screen');
  assertClean();
});

journey('iPhone 17: meeting prep sheet from Today (Priya)', async (env) => {
  const admin = await env.signInAs('Dana Whitlock');
  await admin.page.goto(`${env.origin}/admin/tableau`);
  await admin.page.getByRole('link', { name: 'Commercial book of business' }).first().click();
  await admin.page.getByRole('button', { name: 'Sync now' }).click();
  await expect(admin.page.getByText('Unmatched').first()).toBeVisible();

  const { page, assertClean } = await env.signInAs('Priya Nair', IPHONE_17);
  await page.goto(`${env.origin}/me/outlook`);
  await page.getByRole('button', { name: 'Connect Outlook' }).click();
  await expect(page.getByText('Left out in the last 14 days')).toBeVisible();
  await page.goto(`${env.origin}/`);
  const meeting = page.locator('li, tr', { hasText: 'Fleet financing term sheet' }).first();
  await meeting.getByRole('link', { name: 'Prep' }).click();
  await expect(page.getByRole('heading', { name: 'Talking points', level: 2 })).toBeVisible();
  await expect(page.getByText('Room to grow').first()).toBeVisible();
  await assertFits(page, 'the meeting prep sheet');
  await assertTabBarClear(page, 'the meeting prep sheet');
  assertClean();
});

for (const person of ['Priya Nair', 'Marcus Oyelaran']) {
  journey(`iPhone 17: main pages fit the screen (${person})`, async (env) => {
    const { page, assertClean } = await env.signInAs(person, IPHONE_17);
    const paths = [
      '/',
      '/tasks',
      '/deals',
      '/boards',
      '/contacts',
      '/companies',
      '/prospecting',
      '/reports',
      '/reports/pipeline',
      '/reports/forecast',
      '/goals',
      '/loans',
      '/members',
      '/key-dates',
      '/activities',
      '/cards/new',
      '/tasks/new',
      '/deals/new',
    ];
    for (const path of paths) {
      await page.goto(`${env.origin}${path}`);
      await assertFits(page, path);
      await assertTabBarClear(page, path);
    }
    assertClean();
  });
}

journey(
  'Phone at 393px: Today opens on its tiles; the desktop keeps its order (Priya)',
  async (env) => {
    const phone = { ...IPHONE_17, viewport: { width: 393, height: 852 } };
    const { page, assertClean } = await env.signInAs('Priya Nair', phone);
    await expect(page.locator('.b-tiles .tile')).toBeVisible();
    const tops = await page.evaluate(() =>
      [...document.querySelectorAll('.today-queue > .today-block')]
        .filter((block) => block.getBoundingClientRect().height > 0)
        .map((block) => ({
          name: [...block.classList].find((name) => name.startsWith('b-')) ?? '',
          top: block.getBoundingClientRect().top,
        })),
    );
    const tiles = tops.find((block) => block.name === 'b-tiles');
    assert.ok(tiles, 'the tiles are drawn');
    for (const block of tops.filter((entry) => entry.name !== 'b-tiles')) {
      assert.ok(tiles.top < block.top, `the tiles sit above ${block.name}`);
    }
    await assertFits(page, 'Today at 393px');
    await page.setViewportSize({ width: 1440, height: 900 });
    const desktopOrder = await page.evaluate(
      () => getComputedStyle(document.querySelector('.b-tiles')!).order,
    );
    assert.equal(desktopOrder, '0', 'the desktop keeps the markup order');
    assertClean();
  },
);
