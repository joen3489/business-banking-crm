/**
 * Follow-through: Priya's stars, document requests and Compose prefill, a referral out, a promised
 * relationship; Tom's "For you" clearing when opened; Marcus's referrals sent on Goals.
 */
import { strict as assert } from 'node:assert';
import type { Page } from 'playwright';
import { expect, journey, openFolded } from './support.ts';

/** `FOLLOW_THROUGH_SHOTS=<folder>` keeps screenshots of the pages at 1440 and 393 pixels. */
async function shoot(page: Page, name: string): Promise<void> {
  const folder = process.env.FOLLOW_THROUGH_SHOTS;
  if (!folder) {
    return;
  }
  for (const width of [1440, 393]) {
    await page.setViewportSize({ width, height: 900 });
    await page.screenshot({ path: `${folder}/${name}-${width}.png`, fullPage: true });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
}

journey('Banker follow-through (Priya, Tom, Marcus)', async (env) => {
  const priya = await env.signInAs('Priya Nair');
  const page = priya.page;
  await expect(page.getByText(/Starred \(\d+\)/)).toBeVisible();
  await shoot(page, 'today-starred');
  await page.goto(`${env.origin}/me/outlook`);
  await page.getByRole('button', { name: 'Connect Outlook' }).click();
  await expect(page.getByText('Left out in the last 14 days')).toBeVisible();

  await page.goto(`${env.origin}/deals?owner=`);
  await page.getByRole('link', { name: 'Kestrel Auto Repair SBA 7(a)' }).click();
  await expect(page.getByRole('button', { name: 'Remove the star' })).toBeVisible();
  const requests = page.locator('section.card', { hasText: 'Document requests' }).first();
  await expect(requests.getByText('2 of 3 outstanding')).toBeVisible();
  await shoot(page, 'deal-requests');
  await requests.getByRole('link', { name: 'Email the outstanding items' }).click();
  const body = await page.locator('textarea[name="body"]').inputValue();
  assert.match(body, /Business tax returns, last 3 years/);
  assert.match(body, /Year-to-date profit and loss and balance sheet/);
  assert.doesNotMatch(body, /Personal financial statement/);
  await shoot(page, 'compose-outstanding');

  await page.goto(`${env.origin}/companies`);
  await page.getByRole('link', { name: 'Brindle Creek Bakery' }).first().click();
  await openFolded(page, 'Refer to another department');
  const refer = page.locator('form[action$="/refer-out"]');
  await refer.locator('select[name="product"]').selectOption({ label: 'Insurance' });
  await refer.locator('input[name="referredTo"]').fill('Agency desk');
  await refer.getByRole('button', { name: 'Send referral' }).click();
  await expect(page.getByText('Saved. Referral sent and noted on the timeline.')).toBeVisible();
  await expect(page.getByText('Referred to Insurance').first()).toBeVisible();
  await shoot(page, 'company-referral');

  await page.goto(`${env.origin}/deals?owner=&status=all`);
  await page.getByRole('link', { name: 'Tallgrass Farm Supply Equipment loan' }).click();
  const promise = page.locator('section.card', { hasText: 'Promised relationship' }).first();
  await expect(promise.getByText('$750,000')).toBeVisible();
  await shoot(page, 'deal-promise');
  priya.assertClean();

  const tom = await env.signInAs('Tom Reyes');
  await expect(tom.page.getByText('For you (1)')).toBeVisible();
  await shoot(tom.page, 'today-for-you');
  await tom.page.getByRole('link', { name: /Priya Nair mentioned you on/ }).click();
  await tom.page.goto(`${env.origin}/`);
  await expect(tom.page.getByText('For you (1)')).toHaveCount(0);
  tom.assertClean();

  const marcus = await env.signInAs('Marcus Oyelaran');
  await marcus.page.goto(`${env.origin}/goals`);
  await expect(marcus.page.getByText('Referrals sent').first()).toBeVisible();
  await shoot(marcus.page, 'goals-referrals');
  await marcus.page.goto(`${env.origin}/reports/activity`);
  await expect(marcus.page.getByText('Referrals sent').first()).toBeVisible();
  marcus.assertClean();
});
