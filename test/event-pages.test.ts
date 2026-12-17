import assert from 'node:assert/strict';
import { test } from 'node:test';
import { close, get, post, signIn, start } from './files-harness.ts';
import type { Browser, Harness } from './files-harness.ts';

const BREAKFAST = 'Chamber of Commerce breakfast';

function eventId(harness: Harness, name: string): string {
  const row = harness.db.prepare('SELECT id FROM events WHERE name = ?').get(name) as {
    id: string;
  };
  return row.id;
}

/** The "People met" figure the events list shows for one event. */
async function countFor(harness: Harness, who: Browser, name: string): Promise<number> {
  const html = await (await get(harness, who, '/events')).text();
  const shown = name.replace("'", '&#39;');
  const row = new RegExp(
    `${shown}</a></td>\\s*<td[^>]*>.*?</td>\\s*<td[^>]*>[^<]*</td>\\s*<td[^>]*>(\\d+)</td>`,
  );
  return Number(row.exec(html)?.[1]);
}

/** The shared contact the walled Special Assets banker met at the breakfast. */
function specialContact(harness: Harness): string {
  const row = harness.db
    .prepare(
      `SELECT c.display_name AS name FROM activities a
       JOIN activity_links l ON l.activity_id = a.id AND l.contact_id IS NOT NULL
       JOIN contacts c ON c.id = l.contact_id
       JOIN users u ON u.id = a.created_by
       WHERE a.event_id = ? AND u.display_name = 'Renee Calder'`,
    )
    .get(eventId(harness, BREAKFAST)) as { name: string };
  return row.name;
}

test('the event page and counts show only the meetings the viewer may see', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  const renee = await signIn(harness, 'renee');
  const hidden = specialContact(harness);
  const page = `/events/${eventId(harness, BREAKFAST)}`;
  // The search box lists her own contacts; the page body is what must not show the hidden meeting.
  const priyaPage = (await (await get(harness, priya, page)).text()).replace(
    /<datalist[\s\S]*?<\/datalist>/,
    '',
  );
  assert.match(priyaPage, /Open<\/span>/);
  assert.match(priyaPage, /No follow-up<\/span>/, 'a person with no follow-up task is marked');
  assert.ok(!priyaPage.includes(hidden), 'Special Assets meetings are hidden from Commercial');
  const reneePage = await (await get(harness, renee, page)).text();
  assert.ok(reneePage.includes(hidden));
  assert.equal(await countFor(harness, priya, BREAKFAST), 3);
  assert.equal(await countFor(harness, renee, BREAKFAST), 1);
  assert.equal(await countFor(harness, priya, "Builders' association mixer"), 2);
  assert.equal(await countFor(harness, renee, "Builders' association mixer"), 1);
  await close(harness);
});

test('an event that does not exist is a 404, and the events list opens for analysts', async () => {
  const harness = await start();
  const lena = await signIn(harness, 'lena');
  assert.equal((await get(harness, lena, '/events/no-such-event')).status, 404);
  assert.equal((await get(harness, lena, '/events')).status, 200);
  assert.match(await (await get(harness, lena, '/')).text(), /Today/);
  await close(harness);
});

test('admins rename and archive events at Settings; bankers cannot', async () => {
  const harness = await start();
  const dana = await signIn(harness, 'dana');
  const priya = await signIn(harness, 'priya');
  const id = eventId(harness, BREAKFAST);
  assert.equal((await get(harness, priya, '/admin/events')).status, 403);
  assert.equal(
    (await post(harness, priya, `/admin/events/${id}/update`, { name: 'x', heldOn: '2026-12-01' }))
      .status,
    403,
  );
  assert.match(await (await get(harness, dana, '/admin/events')).text(), /Chamber of Commerce/);
  const renamed = await post(harness, dana, `/admin/events/${id}/update`, {
    name: 'Chamber breakfast, renamed',
    heldOn: '2026-12-01',
    location: 'Main hall',
    expectedVersion: '1',
  });
  assert.equal(renamed.status, 303);
  await post(harness, dana, `/admin/events/${id}/archive`, { expectedVersion: '2' });
  const picker = await (await get(harness, priya, '/cards/new')).text();
  assert.ok(!picker.includes('Chamber breakfast, renamed'), 'archived events leave the picker');
  assert.match(await (await get(harness, priya, `/events/${id}`)).text(), /Archived/);
  await close(harness);
});
