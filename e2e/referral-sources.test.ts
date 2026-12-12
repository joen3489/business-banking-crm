/** Referral sources worked as relationships: timeline, tasks, last contacted and a prospect list. */
import { expect, journey, openFolded } from './support.ts';

journey('Referral sources (Priya)', async (env) => {
  const { page, assertClean } = await env.signInAs('Priya Nair');

  await page.goto(`${env.origin}/referral-sources`);
  await expect(page.getByRole('heading', { name: 'Referral sources', level: 1 })).toBeVisible();
  await expect(page.getByRole('columnheader', { name: 'Last contacted' })).toBeVisible();
  await page.getByLabel('Not contacted in').selectOption('30');
  await page.getByRole('button', { name: 'Filter' }).click();
  await expect(page.getByRole('link', { name: 'Voss Commercial Brokerage' })).toBeVisible();

  await page.goto(`${env.origin}/referral-sources`);
  await page.getByRole('link', { name: 'Brightwater Tax Partners' }).click();
  await expect(
    page.getByRole('heading', { name: 'Brightwater Tax Partners', level: 1 }),
  ).toBeVisible();
  await expect(page.getByText('Lunch to talk about her clients')).toBeVisible();

  await openFolded(page, 'Log a meeting');
  const meeting = page.locator('form[action="/activities/log/meeting"]');
  await meeting.locator('input[name="subject"]').fill('Year-end coffee with the partners');
  await meeting.getByRole('button', { name: 'Log meeting' }).click();
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
  await expect(page.getByText('Year-end coffee with the partners')).toBeVisible();

  await openFolded(page, 'Add a task');
  const task = page.locator('form[action="/tasks"]');
  await task.locator('input[name="title"]').fill('Send the holiday card');
  await task.getByRole('button', { name: 'Add task' }).click();
  await expect(page.getByText('Task added.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Send the holiday card' })).toBeVisible();

  await openFolded(page, 'Add to a prospect list');
  await page.locator('#add-to-prospect-list select[name="listId"]').selectOption({
    label: 'Borrower prospects',
  });
  await page.locator('#add-to-prospect-list').getByRole('button', { name: 'Add to list' }).click();
  await expect(page.getByText('Added to the list.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Borrower prospects' })).toBeVisible();

  assertClean();
});
