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
  await page.locator('summary', { hasText: 'Log a call' }).first().click();
  const callForm = page.locator('form[action="/activities/log/call"]');
  await callForm.locator('input[name="subject"]').fill('Phone check-in');
  await callForm.getByRole('button', { name: 'Log call' }).click();
  await expect(page.getByText('Phone check-in', { exact: true })).toBeVisible();
  await assertFits(page, 'the deal after a call');
  await assertTabBarClear(page, 'a deal');

  await tabs.getByRole('link', { name: 'Scan card' }).click();
  await expect(page.getByText('Take a photo of the card')).toBeVisible();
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
    .getByRole('link', { name: 'Pipeline boards' })
    .click();
  await expect(page.getByRole('heading', { name: 'Boards', level: 1 })).toBeVisible();
  await assertFits(page, 'the board');
  const column = await page.locator('.board-column').first().boundingBox();
  assert.ok(column !== null && column.width > 300, 'a board column fills most of the screen');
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
