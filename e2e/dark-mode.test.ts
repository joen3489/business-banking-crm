/** Dark mode: the account menu's Dark button changes the page and the choice survives other pages and a new sign-in. */
import { strict as assert } from 'node:assert';
import { expect, journey } from './support.ts';
import type { Page } from 'playwright';

async function chooseTheme(page: Page, name: string): Promise<void> {
  await page.locator('details.account > summary').click();
  await page.getByRole('button', { name, exact: true }).click();
  await page.waitForLoadState();
}

const themeOf = (page: Page) => page.locator('html').getAttribute('data-theme');
const backgroundOf = (page: Page) =>
  page.evaluate(() => getComputedStyle(document.body).backgroundColor);

journey('Dark mode toggle persists (Priya)', async (env) => {
  const { page, assertClean } = await env.signInAs('Priya Nair');
  await chooseTheme(page, 'Light');
  assert.equal(await themeOf(page), 'light');
  const lightBackground = await backgroundOf(page);

  await chooseTheme(page, 'Dark');
  assert.equal(await themeOf(page), 'dark');
  const darkBackground = await backgroundOf(page);
  assert.notEqual(darkBackground, lightBackground, 'dark mode repaints the page');

  await page.goto(`${env.origin}/deals?owner=`);
  assert.equal(await themeOf(page), 'dark', 'another page stays dark');
  await page.reload();
  assert.equal(await themeOf(page), 'dark', 'a reload stays dark');
  assert.equal(await backgroundOf(page), darkBackground);

  await page.locator('details.account > summary').click();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.getByRole('button', { name: /Marcus Oyelaran/ }).click();
  await expect(page.getByText('Team pipeline')).toBeVisible();
  assert.equal(await themeOf(page), 'dark', 'the choice follows the browser, not the account');

  await chooseTheme(page, 'System');
  assert.equal(await themeOf(page), 'system');
  assertClean();
});
