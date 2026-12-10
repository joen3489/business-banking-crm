/** Banker files: the deal's files panel, an upload, a share link and the Team library. */
import { expect, journey } from './support.ts';

journey('Banker files (Priya)', async (env) => {
  const { page, assertClean } = await env.signInAs('Priya Nair');
  await page.goto(`${env.origin}/me/outlook`);
  await page.getByRole('button', { name: 'Connect Outlook' }).click();
  await page.goto(`${env.origin}/deals?owner=`);
  await page.getByRole('link', { name: 'Cobalt Ridge Machining Equipment' }).click();

  const files = page.locator('#files');
  await expect(files.getByText('Cobalt Ridge Machining - Equipment')).toBeVisible();
  await expect(files.getByText('Missing')).toBeVisible();
  await files.getByRole('link', { name: 'Financials' }).first().click();
  await expect(page.getByText('Balance sheet, last full year.pdf')).toBeVisible();

  await files.locator('input[name="file"]').setInputFiles({
    name: 'Signed engagement letter.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.4 demo'),
  });
  await files.getByRole('button', { name: 'Upload' }).click();
  await expect(page.getByText('Signed engagement letter.pdf').first()).toBeVisible();
  await expect(page.getByText('Uploaded Signed engagement letter.pdf')).toBeVisible();

  await files.getByRole('link', { name: 'Share' }).first().click();
  await expect(page.getByRole('heading', { name: 'Share a file', level: 1 })).toBeVisible();
  await page.getByRole('button', { name: 'Create link' }).click();
  await expect(page.getByText('Link to copy')).toBeVisible();
  await page.getByRole('link', { name: 'Back to the deal' }).click();
  await expect(
    page.getByText('Shared Balance sheet, last full year.pdf with people in the credit union'),
  ).toBeVisible();
  await page.locator('#files').getByRole('link', { name: 'Team Library' }).click();
  console.log(await page.locator('main').innerText());
  await expect(page.getByRole('heading', { name: 'Team Library', level: 1 })).toBeVisible();
  await expect(page.getByText('Welcome to the team library.docx')).toBeVisible();
  await page.getByRole('link', { name: 'Marketing' }).first().click();
  await expect(page.getByRole('heading', { name: 'Team Library', level: 1 })).toBeVisible();
  assertClean();
});
