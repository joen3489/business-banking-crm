/** Relationships: a company on five pipelines, each a click away, its share of basket, and a new relationship. */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, journey } from './support.ts';

const SHOTS = '/tmp/claude-0/s/270344371078/scratchpad/build/pp2';

journey('Banker opens a company on five pipelines and clicks into each (Priya)', async (env) => {
  mkdirSync(SHOTS, { recursive: true });
  const { page, assertClean } = await env.signInAs('Priya Nair');
  await page.setViewportSize({ width: 1440, height: 900 });
  const shot = (name: string) =>
    page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true });

  await page.goto(`${env.origin}/companies`);
  await page.getByRole('link', { name: 'Saltmarsh Seafood Co' }).first().click();
  const strip = page.getByRole('navigation', { name: 'Pipelines' });
  const links = strip.getByRole('link');
  await expect(links).toHaveCount(5);
  await expect(strip.getByRole('link', { name: /Relationships: Proposing/ })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Share of basket' })).toBeVisible();
  await expect(page.getByText('Not yet discussed')).toBeVisible();
  await shot('1-company-desktop');
  const companyUrl = page.url();

  for (let index = 0; index < 5; index++) {
    await page.goto(companyUrl);
    const link = strip.getByRole('link').nth(index);
    const href = (await link.getAttribute('href')) ?? '';
    await link.click();
    await page.waitForURL(`**${href}`);
    if (index === 0) {
      await expect(page.getByRole('link', { name: 'Add a product deal' })).toBeVisible();
      await shot('2-relationship-deal-desktop');
    } else {
      await expect(page.getByRole('link', { name: /Part of the relationship with/ })).toBeVisible();
    }
  }

  await page.goto(companyUrl);
  await page.getByRole('link', { name: 'Start a deal' }).first().click();
  await expect(page.getByRole('heading', { name: 'New deal' })).toBeVisible();

  await page.goto(`${env.origin}/boards/relationships`);
  await expect(page.getByText(/\d+ products? · \$[\d.]+[KM]? open/).first()).toBeVisible();
  await shot('3-board-desktop');
  await page.goto(`${env.origin}/reports/relationships`);
  await expect(page.getByRole('link', { name: 'Saltmarsh Seafood Co' })).toBeVisible();
  await shot('4-report-desktop');

  await page.setViewportSize({ width: 393, height: 852 });
  await page.goto(companyUrl);
  await expect(page.getByRole('navigation', { name: 'Pipelines' })).toBeVisible();
  await shot('5-company-phone');
  await page.getByRole('navigation', { name: 'Pipelines' }).getByRole('link').first().click();
  await shot('6-relationship-deal-phone');
  await page.goto(`${env.origin}/boards/relationships`);
  await shot('7-board-phone');
  assertClean();
});

journey('Banker starts a relationship from the company page (Priya)', async (env) => {
  const { page, assertClean } = await env.signInAs('Priya Nair');
  await page.goto(`${env.origin}/companies`);
  await page.getByRole('link', { name: 'Foxglove Landscaping' }).first().click();
  await page.getByRole('link', { name: 'Start relationship' }).click();
  await page.locator('input[name="estimatedSizeDollars"]').fill('750000');
  await page.screenshot({ path: join(SHOTS, '8-start-desktop.png'), fullPage: true });
  await page.getByRole('button', { name: 'Start relationship' }).click();
  await expect(page.getByText('Saved. Relationship started.')).toBeVisible();
  await expect(page.getByText('Estimated relationship size')).toBeVisible();
  await page.getByRole('link', { name: 'Foxglove Landscaping' }).first().click();
  await expect(
    page
      .getByRole('navigation', { name: 'Pipelines' })
      .getByRole('link', { name: /Relationships: Target/ }),
  ).toBeVisible();
  await expect(page.getByRole('link', { name: 'Start relationship' })).toHaveCount(0);
  assertClean();
});
