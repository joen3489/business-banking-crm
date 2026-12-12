/** Admin (Dana): upload a CSV, read the dry run, commit it, then undo it; at desktop and phone width. */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, journey } from './support.ts';

const SHOTS = '/tmp/claude-0/s/270344371078/scratchpad/build/i2-import-ui';
process.env.CRM_IMPORT_DIR = mkdtempSync(join(tmpdir(), 'crm-e2e-imports-'));

journey('Admin imports a file, commits it and undoes it', async (env) => {
  mkdirSync(SHOTS, { recursive: true });
  const file = join(mkdtempSync(join(tmpdir(), 'crm-e2e-csv-')), 'new-clients.csv');
  writeFileSync(
    file,
    'Record ID,Company name,Domain\n91001,Lakeside Print Works,lakesideprint.example\n91002,Orchard Lane Dental,orchardlane.example\n',
  );
  const { page, assertClean } = await env.signInAs('Dana Whitlock');
  const shot = (name: string) =>
    page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true });

  await page.goto(`${env.origin}/admin/imports`);
  await expect(page.getByRole('heading', { name: 'Import a file' })).toBeVisible();
  await shot('1-imports-desktop');
  await page.locator('input[type="file"]').setInputFiles(file);
  await page.getByRole('button', { name: 'Upload and check' }).click();
  await expect(page.getByText('Dry run finished')).toBeVisible();
  await expect(page.getByText('Commit this import').first()).toBeVisible();
  await shot('2-dry-run-desktop');

  await page.locator('summary', { hasText: 'Commit this import' }).click();
  await expect(page.getByText('This will save 2 new records')).toBeVisible();
  await page.getByRole('button', { name: 'Yes, commit this import' }).click();
  await expect(page.getByText('Import committed')).toBeVisible();
  await shot('3-committed-desktop');
  await page.goto(`${env.origin}/companies`);
  await expect(page.getByText('Lakeside Print Works').first()).toBeVisible();

  await page.goto(`${env.origin}/admin/imports`);
  await expect(page.getByRole('link', { name: 'new-clients.csv' }).first()).toBeVisible();
  await expect(page.getByText('Include enrichment lookups')).toBeVisible();
  await page.getByRole('link', { name: 'new-clients.csv' }).first().click();
  await page.locator('summary', { hasText: 'Undo this import' }).click();
  await page.getByRole('button', { name: 'Yes, undo this import' }).click();
  await expect(page.getByText('Import undone')).toBeVisible();
  await shot('4-undone-desktop');
  await page.goto(`${env.origin}/companies`);
  await expect(page.getByText('Lakeside Print Works')).toHaveCount(0);

  await page.setViewportSize({ width: 393, height: 852 });
  await page.goto(`${env.origin}/admin/imports`);
  await shot('5-imports-phone');
  await page.getByRole('link', { name: 'new-clients.csv' }).first().click();
  await shot('6-batch-phone');
  await page.goto(`${env.origin}/admin/users`);
  await expect(page.locator('summary', { hasText: 'Pre-register a user' })).toBeVisible();
  await shot('7-users-phone');
  assertClean();
});
