import assert from 'node:assert/strict';
import { test } from 'node:test';
import { companyRoleFromTitle, dealRoleFromTitle } from '../src/domain/after-meeting.ts';
import { close, get, post, start } from './files-harness.ts';
import { fieldsOf, one, priyaWithMeeting } from './after-meeting-harness.ts';

test('a new person goes through the duplicate guard; the title picks the role, never Employee', async () => {
  const harness = await start();
  const { priya, meeting } = await priyaWithMeeting(harness);
  const existing = one<{ value: string }>(
    harness,
    "SELECT value FROM contact_methods WHERE kind = 'email' LIMIT 1",
  ).value;
  const fields = { firstName: 'Sandra', lastName: 'Lowell', title: 'Controller', email: existing };
  const refused = await post(harness, priya, `/deals/${meeting.dealId}/contacts/new`, fields);
  assert.equal(refused.status, 409);
  assert.match(await refused.text(), /Create anyway/);
  assert.equal(
    one(harness, "SELECT 1 FROM contacts WHERE display_name = 'Sandra Lowell'"),
    undefined,
  );
  const made = await post(harness, priya, `/deals/${meeting.dealId}/contacts/new`, {
    ...fields,
    confirmDuplicate: 'on',
  });
  assert.equal(made.status, 303);
  assert.match(
    made.headers.get('location') ?? '',
    new RegExp(`/deals/${meeting.dealId}\\?saved=person`),
  );
  const person = one<{ id: string }>(
    harness,
    "SELECT id FROM contacts WHERE display_name = 'Sandra Lowell'",
  );
  const company = one<{ role: string }>(
    harness,
    'SELECT role FROM company_contacts WHERE contact_id = ?',
    person.id,
  );
  assert.equal(company.role, 'controller');
  const deal = await (await get(harness, priya, `/deals/${meeting.dealId}`)).text();
  assert.match(deal, /Sandra Lowell/);
  const untitled = await post(harness, priya, `/deals/${meeting.dealId}/contacts/new`, {
    firstName: 'Pat',
    lastName: 'Untitled',
  });
  assert.equal(untitled.status, 303);
  assert.equal(
    one<{ role: string }>(
      harness,
      `SELECT role FROM company_contacts WHERE contact_id =
         (SELECT id FROM contacts WHERE display_name = 'Pat Untitled')`,
    ).role,
    'other',
  );
  await close(harness);
});

test('titles map to roles by keyword and fall back to Other', () => {
  const cases: [string, string][] = [
    ['CFO', 'cfo'],
    ['Chief Financial Officer', 'cfo'],
    ['Controller', 'controller'],
    ['Owner and President', 'owner'],
    ['Vice President of Sales', 'officer'],
    ['Office assistant', 'other'],
  ];
  for (const [title, role] of cases) {
    assert.equal(companyRoleFromTitle(title), role, title);
  }
  assert.equal(companyRoleFromTitle(null), 'other');
  assert.equal(dealRoleFromTitle('CPA'), 'outside_cpa');
});

test('a deal at its last open stage cannot be moved on, and nothing else in the save is kept', async () => {
  const harness = await start();
  const { priya, meeting } = await priyaWithMeeting(harness);
  harness.db
    .prepare(
      `UPDATE deals SET stage_id = (SELECT s.id FROM pipeline_stages s WHERE s.pipeline_id = deals.pipeline_id
         AND s.kind = 'open' AND s.archived = 0 ORDER BY s.position DESC LIMIT 1) WHERE id = ?`,
    )
    .run(meeting.dealId);
  const refused = await post(
    harness,
    priya,
    '/meetings/after',
    fieldsOf(meeting, { moveStage: 'on' }),
  );
  assert.equal(refused.status, 409);
  assert.equal(
    one<{ body: string }>(harness, 'SELECT body FROM activities WHERE id = ?', meeting.id).body,
    meeting.body,
  );
  await close(harness);
});

test('the sheet and the prep sheet offer the next step', async () => {
  const harness = await start();
  const { priya, meeting } = await priyaWithMeeting(harness);
  const sheet = await (await get(harness, priya, `/meetings/after?activity=${meeting.id}`)).text();
  assert.match(sheet, /Move to /);
  assert.match(sheet, /name="followUpWhen"/);
  assert.match(sheet, /Someone new you met/);
  assert.match(sheet, /Mark done/);
  const prep = await (
    await get(harness, priya, `/companies/${meeting.companyId}/prep?meeting=${meeting.id}`)
  ).text();
  assert.match(
    prep,
    new RegExp(`href="/meetings/after\\?activity=${meeting.id}">Log this meeting`),
  );
  assert.match(prep, /href="https:\/\/maps\.apple\.com\/\?q=/);
  assert.match(prep, /href="tel:/);
  assert.match(prep, /href="mailto:/);
  const today = await (await get(harness, priya, '/')).text();
  assert.match(today, /class="meeting-prep" href="\/meetings\/after\?activity=[0-9a-f-]+">Log it/);
  await close(harness);
});
