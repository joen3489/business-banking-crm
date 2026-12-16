/** Banker task: open a task from a deal, see who to call, log the call, finish it, and follow up an activity. */
import { expect, journey, openFolded } from './support.ts';

journey('Banker works a task from a deal (Priya)', async (env) => {
  const { page, assertClean } = await env.signInAs('Priya Nair');

  await page.getByRole('link', { name: 'Deals', exact: true }).first().click();
  await page
    .getByRole('link', { name: 'Foxglove Landscaping Conventional line of credit' })
    .click();
  await openFolded(page, 'Add a task');
  const taskForm = page.locator('form[action="/tasks"]');
  await taskForm.locator('input[name="title"]').fill('Ask for the year-end statements');
  await taskForm.getByRole('button', { name: 'Add task' }).click();
  await page.getByRole('link', { name: 'Ask for the year-end statements' }).click();

  await expect(
    page.getByRole('heading', { name: 'Ask for the year-end statements' }),
  ).toBeVisible();
  await expect(page.getByRole('link', { name: /^Deal: Foxglove Landscaping/ })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Who to contact' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Snooze' })).toBeVisible();

  await page.getByRole('link', { name: 'Log a call' }).click();
  const callForm = page.locator('form[action="/activities/log/call"]');
  await callForm.locator('input[name="subject"]').fill('Asked for statements');
  await callForm.getByRole('button', { name: 'Log call' }).click();
  await expect(
    page.getByRole('heading', { name: 'Ask for the year-end statements' }),
  ).toBeVisible();
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible();

  // The deal's call form ticked this follow-up done, so the task is finished.
  await expect(page.getByRole('button', { name: 'Reopen' })).toBeVisible();

  await page
    .getByRole('link', { name: 'Foxglove Landscaping Conventional line of credit' })
    .first()
    .click();
  await openFolded(page, 'Add a task');
  await taskForm.locator('input[name="title"]').fill('Send the signed term sheet');
  await taskForm.getByRole('button', { name: 'Add task' }).click();
  await page.getByRole('link', { name: 'Send the signed term sheet' }).click();
  await page.getByRole('button', { name: 'Mark done' }).click();
  await expect(page.getByText('Task marked done.', { exact: true })).toBeVisible();
  await expect(
    page.getByRole('heading', {
      name: 'Foxglove Landscaping Conventional line of credit',
      level: 1,
    }),
  ).toBeVisible();

  await page.getByRole('link', { name: 'Asked for statements' }).first().click();
  await expect(page.getByRole('link', { name: 'Activities', exact: true }).first()).toBeVisible();
  await page.getByRole('link', { name: 'Add a follow-up task' }).click();
  await page.getByRole('button', { name: 'Create task' }).click();
  await expect(page.getByText('Task added.', { exact: true })).toBeVisible();
  assertClean();
});
