/** The private Not logged list: turn it on, reconnect, add a sender as a contact, dismiss. At 1440 and 393px. */
import { strict as assert } from 'node:assert';
import { mkdirSync } from 'node:fs';
import type { Page } from 'playwright';
import { IPHONE_17, expect, journey } from './support.ts';

const SHOTS = '/tmp/claude-0/s/270344371078/scratchpad/build/m1';
const DESKTOP = { viewport: { width: 1440, height: 900 } };
const PHONE_393 = { ...IPHONE_17, viewport: { width: 393, height: 852 } };

async function shot(page: Page, name: string): Promise<void> {
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
}

async function assertFits(page: Page, where: string): Promise<void> {
  const wide = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  assert.equal(wide, false, `${where} scrolls sideways`);
}

journey('Not logged list (Priya)', async (env) => {
  const { page, assertClean } = await env.signInAs('Priya Nair', DESKTOP);
  await page.goto(`${env.origin}/me/outlook`);
  await page.getByRole('button', { name: 'Connect Outlook' }).click();
  const setting = page.locator('form[action="/me/outlook/not-logged/setting"]');
  await expect(setting).toBeVisible();
  assert.equal(await setting.getByRole('checkbox').isChecked(), false, 'off by default');
  await page.goto(`${env.origin}/me/outlook/not-logged`);
  await expect(page.getByText('This list is off')).toBeVisible();

  await page.goto(`${env.origin}/me/outlook`);
  await setting.getByRole('checkbox').check();
  await setting.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Saved.')).toBeVisible();
  await shot(page, 'outlook-setting-1440');

  // Reconnecting reads the last 30 days again, now with the list on.
  await page.locator('summary', { hasText: 'Disconnect' }).click();
  await page.getByRole('button', { name: 'Yes, disconnect' }).click();
  await page.getByRole('button', { name: 'Connect Outlook' }).click();
  await page.getByRole('link', { name: /Open your Not logged list/ }).click();
  await expect(page.getByText('Spring paper catalog')).toBeVisible();
  await expect(page.getByText('sales@bulkpaper-supply.test')).toBeVisible();
  await expect(page.getByText('Wire details for closing')).toHaveCount(0);
  await shot(page, 'not-logged-1440');

  const phone = await env.signInAs('Priya Nair', PHONE_393);
  await phone.page.goto(`${env.origin}/me/outlook`);
  await assertFits(phone.page, 'Outlook connection');
  await shot(phone.page, 'outlook-setting-393');
  await phone.page.goto(`${env.origin}/me/outlook/not-logged`);
  await assertFits(phone.page, 'Not logged');
  await shot(phone.page, 'not-logged-393');
  phone.assertClean();
  await page.getByRole('link', { name: 'Add as contact' }).first().click();
  assert.equal(await page.getByLabel('Email').inputValue(), 'sales@bulkpaper-supply.test');
  await shot(page, 'add-as-contact-1440');
  await page.getByLabel('First name').fill('Sales');
  await page.getByRole('button', { name: 'Create contact' }).click();
  await expect(page.getByRole('heading', { name: /Sales/, level: 1 })).toBeVisible();
  await page.goto(`${env.origin}/me/outlook/not-logged`);
  await expect(page.getByText('Spring paper catalog')).toHaveCount(0);
  assertClean();
});
