/** Scan a business card: the sample card, the review page, the saved contact, its meeting and its follow-up. */
import { strict as assert } from 'node:assert';
import { expect, journey } from './support.ts';

journey('Scan a business card (Priya)', async (env) => {
  const { page, assertClean } = await env.signInAs('Priya Nair');

  await page.getByRole('link', { name: 'Scan a card' }).click();
  await expect(page.getByRole('heading', { name: 'Scan a business card', level: 1 })).toBeVisible();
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
