/** Admin pages at 25-person scale, key-date actions, the events follow-up and the win offer, at 1440 and 393 wide. */
import { strict as assert } from 'node:assert';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, journey } from './support.ts';

const SHOTS = '/tmp/claude-0/s/270344371078/scratchpad/build/s1-admin';
const DESKTOP = { viewport: { width: 1440, height: 900 } };
const PHONE = { viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true };

journey('Admin pages scale; key dates, events and wins offer the next step', async (env) => {
  mkdirSync(SHOTS, { recursive: true });
  for (const [label, options] of [
    ['desktop', DESKTOP],
    ['phone', PHONE],
  ] as const) {
    const { page, assertClean } = await env.signInAs('Dana Whitlock', options);
    const shot = (name: string) =>
      page.screenshot({ path: join(SHOTS, `${name}-${label}.png`), fullPage: true });
    await page.goto(`${env.origin}/admin/users`);
    await expect(page.locator('summary', { hasText: 'Pre-register a user' })).toBeVisible();
    const height = await page.evaluate(
      () => document.querySelector('main')!.getBoundingClientRect().bottom + window.scrollY,
    );
    if (label === 'desktop') {
      assert.ok(height < 900, `the users page is ${height}px tall at 1440 wide`);
    }
    await shot('1-users');
    await page.getByRole('searchbox', { name: 'Find a person' }).fill('priya');
    await page.getByRole('button', { name: 'Filter' }).click();
    await expect(page.getByText('priya.nair@cu-demo.test')).toBeVisible();
    await page.getByRole('link', { name: 'Edit' }).first().click();
    await expect(page.getByRole('button', { name: 'Set team' })).toBeVisible();
    await shot('2-user-edit');
    await page.goto(`${env.origin}/admin/choices?open=list-product_family#list-product_family`);
    await shot('3-choice-lists');
    await page.goto(`${env.origin}/admin/ask-it`);
    await expect(page.getByText('CRM_TABLEAU_URL')).toBeVisible();
    await shot('4-ask-it');
    assertClean();
  }

  for (const [label, options] of [
    ['desktop', DESKTOP],
    ['phone', PHONE],
  ] as const) {
    const { page, assertClean } = await env.signInAs('Priya Nair', options);
    const shot = (name: string) =>
      page.screenshot({ path: join(SHOTS, `${name}-${label}.png`), fullPage: true });
    await page.goto(`${env.origin}/key-dates`);
    await expect(page.getByRole('link', { name: 'Create task' })).toBeVisible();
    await shot('5-key-dates');
    const renewal = page.getByRole('link', { name: 'Start renewal deal' }).first();
    await renewal.click();
    await expect(page.getByRole('heading', { name: 'New deal', level: 1 })).toBeVisible();
    await shot('6-renewal-deal');
    await page.goto(`${env.origin}/events`);
    const events = await page
      .locator('tbody a')
      .evaluateAll((links) => links.map((link) => link.getAttribute('href') ?? ''));
    for (const href of events) {
      await page.goto(`${env.origin}${href}`);
      const add = page.getByRole('button', { name: 'Add follow-up' }).first();
      if ((await add.count()) === 0) {
        continue;
      }
      await shot('7-event-missing');
      await add.click();
      await expect(page.getByText('Saved.')).toBeVisible();
      await shot('8-event-saved');
      break;
    }
    await page.goto(`${env.origin}/deals`);
    await page.locator('tbody a').first().click();
    await page.goto(`${page.url().split('?')[0]}/win`);
    await page.getByRole('button', { name: 'Win this deal' }).click();
    await expect(page.getByText('Saved. Deal won.')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Add the booked loan' })).toBeVisible();
    await shot('9-deal-won');
    assertClean();
  }
});
