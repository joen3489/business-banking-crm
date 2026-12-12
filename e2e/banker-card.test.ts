/** Scan a business card: the sample card, the review page, the saved contact, its meeting and its follow-up. */
import { strict as assert } from 'node:assert';
import { expect, journey } from './support.ts';

journey('Scan a business card (Priya)', async (env) => {
  const { page, assertClean } = await env.signInAs('Priya Nair');

  await page.getByRole('link', { name: 'Add a card' }).click();
  await expect(page.getByRole('heading', { name: 'Add a business card', level: 1 })).toBeVisible();
  await page.getByRole('link', { name: 'Try a sample card' }).click();
  assert.match(await page.locator('textarea[name="cardText"]').inputValue(), /Wes Hartigan/);
  await page.locator('select[name="eventId"]').selectOption({ index: 1 });
  await page.getByRole('button', { name: 'Read card' }).click();

  await expect(page.getByRole('heading', { name: 'Review the card', level: 1 })).toBeVisible();
  assert.equal(await page.locator('input[name="firstName"]').inputValue(), 'Wes');
  assert.equal(await page.locator('input[name="lastName"]').inputValue(), 'Hartigan');
  assert.ok(await page.locator('input[name="followUp"]').isChecked());
  await page.getByRole('button', { name: 'Save card' }).click();

  await expect(page.getByRole('heading', { name: 'Wes Hartigan', level: 1 })).toBeVisible();
  await expect(page.getByText('Card saved. Follow-up due')).toBeVisible();
  await expect(page.getByText('Met at Chamber of Commerce breakfast on')).toBeVisible();
  await page.goto(`${env.origin}/tasks`);
  await expect(page.getByText('Follow up with Wes Hartigan')).toBeVisible();
  assertClean();
});

const SHOTS = '/tmp/claude-0/s/270344371078/scratchpad/build/c2';
const PHONE = {
  viewport: { width: 393, height: 852 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
};
const DESKTOP = { viewport: { width: 1440, height: 900 } };
const BRODY =
  'Dana Brody\nOwner\nBrody Landscape Supply\n2210 Canal Rd, Toledo OH\nM 419-555-0142\ndana@brodylandscape.test';

for (const [label, options] of [
  ['phone-393', PHONE],
  ['desktop-1440', DESKTOP],
] as const) {
  journey(`A card files its company and scans another (${label})`, async (env) => {
    const { page, assertClean } = await env.signInAs('Priya Nair', options);
    await page.goto(`${env.origin}/cards/new`);
    await page.screenshot({ path: `${SHOTS}/new-${label}.png`, fullPage: true });
    await page.locator('textarea[name="cardText"]').fill(BRODY);
    await page.locator('select[name="eventId"]').selectOption({ index: 1 });
    const eventValue = await page.locator('select[name="eventId"]').inputValue();
    await page.getByRole('button', { name: 'Read card' }).click();
    await expect(page.getByRole('heading', { name: 'Review the card', level: 1 })).toBeVisible();
    assert.equal(
      await page.locator('input[name="companyLegalName"]').inputValue(),
      'Brody Landscape Supply',
    );
    assert.equal(
      await page.locator('input[name="street"]').isVisible(),
      false,
      'address is folded',
    );
    const scrollHeight = await page.evaluate(() => document.documentElement.scrollHeight);
    assert.ok(
      label !== 'phone-393' || scrollHeight < 1700,
      `review is short on a phone (${scrollHeight}px)`,
    );
    await page.screenshot({ path: `${SHOTS}/review-${label}.png`, fullPage: true });
    await page.getByRole('button', { name: 'Save and scan another' }).click();
    await expect(page.getByText('Saved Dana Brody. Next card.')).toBeVisible();
    assert.equal(await page.locator('select[name="eventId"]').inputValue(), eventValue);
    assert.equal(await page.locator('textarea[name="cardText"]').inputValue(), '');
    await page.screenshot({ path: `${SHOTS}/next-${label}.png`, fullPage: true });
    assertClean();
  });
}
