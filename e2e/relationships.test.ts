/** Relationships: a company on seven pipeline lines, each a click away, its holdings grid, and a new relationship. */
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, journey } from './support.ts';

const SHOTS = '/tmp/claude-0/s/270344371078/scratchpad/build/R2-REL2';

journey(
  'Banker opens a company on seven pipeline lines and clicks into each (Priya)',
  async (env) => {
    mkdirSync(SHOTS, { recursive: true });
    const { page, assertClean } = await env.signInAs('Priya Nair');
    await page.setViewportSize({ width: 1440, height: 900 });
    const shot = (name: string) =>
      page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true });

    await page.goto(`${env.origin}/companies`);
    await page.getByRole('link', { name: 'Saltmarsh Seafood Co' }).first().click();
    const strip = page.getByRole('navigation', { name: 'Pipelines' });
    // Each pipeline line links its deal; Start relationship sits beside them.
    const links = strip.locator('a[href^="/deals/"]');
    await expect(links).toHaveCount(7);
    await expect(strip.getByRole('link', { name: /Relationships: Proposing/ })).toBeVisible();
    await expect(strip.getByRole('link', { name: /treasury and payroll/ })).toBeVisible();
    await expect(
      page.locator('#sec-basket[open] > summary', { hasText: 'Share of basket' }),
    ).toBeVisible();
    await expect(page.getByText('Not yet discussed').first()).toBeVisible();
    await expect(page.getByText('Holds now')).toBeVisible();
    await shot('1-company-desktop');
    const companyUrl = page.url();

    for (let index = 0; index < 7; index++) {
      await page.goto(companyUrl);
      const link = links.nth(index);
      const href = (await link.getAttribute('href')) ?? '';
      const relationship = /^Relationships/.test((await link.textContent()) ?? '');
      await link.click();
      await page.waitForURL(`**${href}`);
      if (relationship) {
        await expect(page.getByRole('link', { name: 'Add a product deal' })).toBeVisible();
        await shot(`2-relationship-deal-${index}-desktop`);
      } else {
        await expect(page.getByRole('link', { name: /Part of the relationship:/ })).toBeVisible();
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
  },
);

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
  await expect(page.getByRole('link', { name: 'Start relationship' })).toBeVisible();
  assertClean();
});

journey(
  'Banker adds a product deal from a relationship and lands back on it (Tom)',
  async (env) => {
    const { page, assertClean } = await env.signInAs('Tom Reyes');
    await page.goto(`${env.origin}/deals?kind=relationship`);
    await page
      .getByRole('link', { name: 'Saltmarsh Seafood treasury and payroll' })
      .first()
      .click();
    const relationshipUrl = page.url();
    // A family nobody has raised yet: the form opens on its first product, linked to this relationship.
    await page.getByRole('link', { name: 'Start a deal' }).first().click();
    await page.locator('input[name="name"]').fill('Saltmarsh sweep account');
    await page
      .getByRole('button', { name: /Create deal|Save/ })
      .first()
      .click();
    await expect(page.getByText('Saved. Product deal added to this relationship.')).toBeVisible();
    assert.equal(page.url().split('?')[0], relationshipUrl.split('?')[0]);
    await page.screenshot({ path: join(SHOTS, '9-product-added-desktop.png'), fullPage: true });
    assertClean();
  },
);
