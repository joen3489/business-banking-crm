import assert from 'node:assert/strict';
import { test } from 'node:test';
import { close, get, signIn, start } from './files-harness.ts';

test('the demo fills My sequences: Priya has a contact enrolled, Tom has his own, neither sees the other’s', async () => {
  const harness = await start();
  try {
    const priya = await signIn(harness, 'priya');
    const tom = await signIn(harness, 'tom');
    const priyaList = await (await get(harness, priya, '/sequences')).text();
    assert.match(priyaList, /Term sheet follow-up, 2 touches/);
    assert.doesNotMatch(priyaList, /No sequences yet/);
    assert.doesNotMatch(priyaList, /Renewal heads-up/);
    const tomList = await (await get(harness, tom, '/sequences')).text();
    assert.match(tomList, /Renewal heads-up, 2 touches/);
    assert.doesNotMatch(tomList, /Term sheet follow-up/);

    const row = harness.db
      .prepare(
        `SELECT s.id, e.status, e.current_step, c.display_name AS name,
                (SELECT count(*) FROM sequence_sends x WHERE x.enrollment_id = e.id) AS sends
         FROM sequences s JOIN sequence_enrollments e ON e.sequence_id = s.id
         JOIN contacts c ON c.id = e.contact_id
         WHERE s.name = 'Term sheet follow-up, 2 touches'`,
      )
      .get() as { id: string; status: string; current_step: number; name: string; sends: number };
    assert.deepEqual(
      { status: row.status, step: row.current_step, name: row.name, sends: row.sends },
      { status: 'active', step: 2, name: 'Yara Benedetti', sends: 1 },
    );
    const page = await (await get(harness, priya, `/sequences/${row.id}`)).text();
    assert.match(page, /Yara Benedetti|yara\.benedetti@/);
    assert.equal((await get(harness, tom, `/sequences/${row.id}`)).status, 404);
  } finally {
    await close(harness);
  }
});
