/** Analyst: reports are readable, no write buttons are shown, and a hand-made POST is refused. */
import { strict as assert } from 'node:assert';
import { expect, journey } from './support.ts';

journey('Analyst (Lena)', async (env) => {
  const { page, problems, assertClean } = await env.signInAs('Lena Hofstad');

  await expect(page.getByText('Lena Hofstad').first()).toBeVisible();
  await expect(page.getByRole('link', { name: 'New', exact: true })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Users', exact: true })).toHaveCount(0);

  await page.getByRole('link', { name: 'Reports', exact: true }).first().click();
  await expect(page.getByRole('heading', { name: 'Reports', level: 1 })).toBeVisible();
  await page.getByRole('link', { name: 'Pipeline', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Pipeline', level: 1 })).toBeVisible();
  await page.goto(`${env.origin}/reports/activity`);
  await expect(page.getByRole('heading', { name: 'Banker activity', level: 1 })).toBeVisible();

  await page.goto(`${env.origin}/deals`);
  await page
    .getByRole('link', { name: 'Foxglove Landscaping Conventional line of credit' })
    .click();
  await expect(
    page.getByRole('heading', {
      name: 'Foxglove Landscaping Conventional line of credit',
      level: 1,
    }),
  ).toBeVisible();
  const dealId = page.url().split('/deals/')[1] ?? '';
  assert.ok(dealId.length > 0, 'the deal id is in the address');
  for (const name of [
    'Win',
    'Lose',
    'Log a call',
    'Log a meeting',
    'Log a note',
    'Set owner',
    'Edit details',
  ]) {
    await expect(page.getByRole('button', { name, exact: true })).toHaveCount(0);
    await expect(page.locator('summary', { hasText: name })).toHaveCount(0);
  }
  await expect(page.getByRole('link', { name: 'Email', exact: true })).toHaveCount(0);

  await page.goto(`${env.origin}/reports/builder`);
  const csrf = await page.locator('input[name="_csrf"]').first().inputValue();
  const refused = await page.evaluate(
    async ({ token, id }) => {
      const body = new URLSearchParams({
        _csrf: token,
        idempotencyKey: crypto.randomUUID(),
        expectedVersion: '1',
        closedOn: '2026-12-10',
      });
      const response = await fetch(`/deals/${id}/win`, { method: 'POST', body });
      return response.status;
    },
    { token: csrf, id: dealId },
  );
  assert.equal(refused, 403);
  const writes = problems.filter((line) => line.startsWith('403 POST'));
  assert.equal(writes.length, 1, 'the refused write is the only error');
  problems.splice(problems.indexOf(writes[0] ?? ''), 1);
  const echo = problems.findIndex((line) => line.includes('status of 403'));
  assert.ok(echo >= 0, 'the browser logged the same refusal');
  problems.splice(echo, 1);

  await page.goto(`${env.origin}/deals`);
  await page
    .getByRole('link', { name: 'Foxglove Landscaping Conventional line of credit' })
    .click();
  await expect(page.getByText('Lead (stage 1 of 6)')).toBeVisible();
  assertClean();
});
