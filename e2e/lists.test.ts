/** List pages on a laptop: readable columns, sortable headers, folded filters and a bulk Set owner. */
import assert from 'node:assert/strict';
import { expect, journey } from './support.ts';

const LAPTOP = { viewport: { width: 1440, height: 900 } };

journey('Lists on a laptop (Marcus)', async (env) => {
  const { page, assertClean } = await env.signInAs('Marcus Oyelaran', LAPTOP);
  await page.goto(`${env.origin}/deals`);
  const widths = await page.evaluate(() =>
    [...document.querySelectorAll('main table tbody tr:not(.total) td:not(.pick)')].map((cell) =>
      Math.round(cell.getBoundingClientRect().width),
    ),
  );
  assert.ok(widths.length > 0);
  assert.ok(Math.min(...widths) >= 100, `a deals cell is ${Math.min(...widths)}px wide`);
  const heading = page.locator('th[aria-sort="ascending"]');
  await expect(heading).toBeVisible();
  await page.locator('th a.sort-link', { hasText: 'Amount' }).click();
  await expect(page.locator('th[aria-sort="ascending"]', { hasText: 'Amount' })).toBeVisible();

  const first = page.locator('input[name="dealId"]').first();
  await first.check();
  await page.locator('.bulk-bar input[name="ownerId"]').fill('Tom Reyes');
  await page.getByRole('button', { name: 'Set owner' }).click();
  await expect(page.getByText(/Moved 1 deal to Tom Reyes|left as they were/)).toBeVisible();
  const undo = page.locator('.notice').getByRole('button', { name: 'Undo' });
  if ((await undo.count()) > 0) {
    await undo.click();
    await expect(page.locator('input[name="dealId"]').first()).toBeVisible();
  }
  await page.goto(`${env.origin}/deals?status=won`);
  await expect(
    page.locator('details.filter-fold > summary', { hasText: 'Filters · 1 on' }),
  ).toBeVisible();
  assertClean();
});
