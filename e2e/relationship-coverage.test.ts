/** Relationship coverage: tiers due for a touch, the relationship team, holdings and cross-sell gaps. */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { expect, journey, openFolded } from './support.ts';

const SHOTS = '/tmp/claude-0/s/270344371078/scratchpad/build/R2-REL2';

function shooter(page: Page) {
  mkdirSync(SHOTS, { recursive: true });
  return (name: string) => page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true });
}

journey(
  'Banker works the companies due for a touch and the relationship team (Priya)',
  async (env) => {
    const { page, assertClean } = await env.signInAs('Priya Nair');
    const shot = shooter(page);
    for (const [width, height, size] of [
      [1440, 900, 'desktop'],
      [393, 852, 'phone'],
    ] as const) {
      await page.setViewportSize({ width, height });
      await page.goto(`${env.origin}/`);
      await expect(
        page.getByRole('heading', { name: /Relationships due for a touch \(\d+\)/ }),
      ).toBeVisible();
      await shot(`10-today-touch-${size}`);
      await page.goto(`${env.origin}/companies?due=1&owner=mine`);
      await expect(page.getByRole('link', { name: 'Northfield Veterinary Clinic' })).toBeVisible();
      await shot(`11-companies-due-${size}`);
      await page.goto(`${env.origin}/companies`);
      await page.getByRole('link', { name: 'Saltmarsh Seafood Co' }).first().click();
      // On a phone the team card folds to its summary line and the basket grid is two-line rows.
      await expect(
        page.locator(':is(h2, summary):visible', { hasText: /^Relationship team/ }).first(),
      ).toBeVisible();
      await expect(
        page.getByText(size === 'phone' ? 'Not yet discussed' : 'Holds now').first(),
      ).toBeVisible();
      await shot(`12-company-team-${size}`);
      await page.goto(`${env.origin}/reports/cross-sell?family=treasury`);
      await expect(page.getByRole('link', { name: 'Start a deal' })).toBeVisible();
      await shot(`13-cross-sell-${size}`);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${env.origin}/companies`);
    await page.getByRole('link', { name: 'Brindle Creek Bakery' }).first().click();
    await openFolded(page, 'Add to the team');
    const team = page.locator('#add-team form');
    await team.locator('input[name="userId"]').fill('Tom Reyes');
    await team.locator('select[name="role"]').selectOption({ label: 'Credit analyst' });
    await team.getByRole('button', { name: 'Add to the team' }).click();
    await expect(page.getByText('Saved. Added to the team.')).toBeVisible();
    await page.goto(`${env.origin}/companies?team=mine`);
    await shot('14-on-my-team-desktop');
    assertClean();
  },
);

journey('Admin sets tier cadences and maps a Tableau column to a family (Dana)', async (env) => {
  const { page, assertClean } = await env.signInAs('Dana Whitlock');
  const shot = shooter(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${env.origin}/admin/relationship-tiers`);
  const first = page.locator('form').filter({ has: page.locator('input[name="cadenceDays"]') });
  await first.first().locator('input[name="cadenceDays"]').fill('45');
  await first.first().getByRole('button').click();
  await expect(page.getByText(/Saved/)).toBeVisible();
  await shot('15-tiers-desktop');
  await page.setViewportSize({ width: 393, height: 852 });
  await shot('15-tiers-phone');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${env.origin}/admin/tableau`);
  await page
    .getByRole('link', { name: /book of business/i })
    .first()
    .click();
  await expect(page.getByRole('heading', { name: 'Product holdings' })).toBeVisible();
  await shot('16-holdings-mapping-desktop');
  assertClean();
});
