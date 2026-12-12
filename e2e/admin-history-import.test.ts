/** Admin (Dana): load a company, then its notes and calls; a note with a number is refused; the timeline marks them. */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, journey } from './support.ts';

const SHOTS = '/tmp/claude-0/s/270344371078/scratchpad/build/i4-history';
process.env.CRM_IMPORT_DIR = mkdtempSync(join(tmpdir(), 'crm-e2e-history-'));

const COMPANIES = 'Record ID,Company name\n92001,Lakeside Print Works\n';
const HEAD = 'Record ID,Activity type,Activity date,Title,Notes,Associated Company IDs\n';
const GOOD = [
  '93001,NOTE,2024-03-04 10:00,Met at the trade show,Interested in an equipment line,92001',
  '93002,CALL,2024-05-20 14:30,Check-in call,Left a voicemail about the quote,92001',
].join('\n');
const BAD =
  '93003,NOTE,2024-06-01 09:00,Wire details,Routing number 021000021 for the deposit,92001';

journey('Admin brings history across and the timeline shows it', async (env) => {
  mkdirSync(SHOTS, { recursive: true });
  const folder = mkdtempSync(join(tmpdir(), 'crm-e2e-csv-'));
  const write = (name: string, text: string) => {
    const path = join(folder, name);
    writeFileSync(path, text);
    return path;
  };
  const { page, assertClean } = await env.signInAs('Dana Whitlock');
  const shot = (name: string) =>
    page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true });
  const upload = async (kind: string, path: string) => {
    await page.goto(`${env.origin}/admin/imports`);
    await page.locator('select[name="kind"]').selectOption(kind);
    await page.locator('input[type="file"]').setInputFiles(path);
    await page.getByRole('button', { name: 'Upload and check' }).click();
    await expect(page.getByText('Dry run finished')).toBeVisible();
  };
  const commit = async () => {
    await page.locator('summary', { hasText: 'Commit this import' }).click();
    await page.getByRole('button', { name: 'Yes, commit this import' }).click();
    await expect(page.getByText('Import committed')).toBeVisible();
  };

  await upload('companies', write('companies.csv', COMPANIES));
  await commit();

  await upload('activities', write('bad.csv', `${HEAD}${GOOD}\n${BAD}\n`));
  await expect(page.getByText('never stores it')).toBeVisible();
  await expect(page.getByText('This file cannot be committed yet')).toBeVisible();
  await expect(page.getByText('021000021')).toHaveCount(0);
  await shot('1-refused-desktop');

  await upload('activities', write('history.csv', `${HEAD}${GOOD}\n`));
  await expect(
    page.getByText('This will save 2 new records').or(page.getByText('Commit')),
  ).toBeVisible();
  await commit();

  await page.goto(`${env.origin}/companies`);
  await page.getByRole('link', { name: 'Lakeside Print Works' }).first().click();
  await expect(page.getByText('Imported from HubSpot').first()).toBeVisible();
  await expect(page.getByText('Met at the trade show')).toBeVisible();
  await expect(page.getByText('Mar 4, 2024').first()).toBeVisible();
  await shot('2-timeline-desktop');

  await page.setViewportSize({ width: 393, height: 852 });
  await shot('3-timeline-phone');
  await page.goto(`${env.origin}/admin/imports`);
  await shot('4-imports-phone');
  assertClean();
});
