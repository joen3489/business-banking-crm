import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ADMIN, BANKER, freshDatabase, run } from './helpers.ts';
import { startClient } from './sight-client.ts';
import { buildWorld } from './sight-world.ts';

function pairOnPages() {
  const db = freshDatabase();
  const survivor = run(db, ADMIN, 'company.create', {
    legalName: 'Harborview Marine Supply, LLC',
    city: 'Cleveland',
  });
  const loser = run(db, ADMIN, 'company.create', {
    legalName: 'Harborview Marine Supply LLC',
    city: 'Parma',
    phone: '216-555-0142',
    confirmDuplicate: true,
  });
  return { db, survivor: survivor.id, loser: loser.id };
}

test('the duplicates page shows what helps choose, and links are for admins and managers', async () => {
  const { db, survivor, loser } = pairOnPages();
  const client = await startClient(db);
  try {
    const page = await client.get(ADMIN, '/companies/duplicates');
    assert.match(page.text, /Cleveland/);
    assert.match(page.text, /Parma/);
    assert.match(page.text, /Typed in/);
    assert.match(page.text, new RegExp(`/companies/${loser}/merge`));
    assert.match((await client.get(ADMIN, '/companies')).text, /Possible duplicates/);
    assert.equal((await client.get(BANKER, '/companies/duplicates')).status, 403);
    assert.doesNotMatch((await client.get(BANKER, '/companies')).text, /Possible duplicates/);
    assert.equal((await client.get(BANKER, `/companies/${survivor}/merge`)).status, 403);
  } finally {
    client.close();
  }
});

test('pick, preview, merge, follow the old address, undo', async () => {
  const { db, survivor, loser } = pairOnPages();
  const client = await startClient(db);
  try {
    const picker = await client.get(ADMIN, `/companies/${loser}/merge?q=harborview`);
    assert.match(picker.text, new RegExp(`merge\\?into=${survivor}`));
    const preview = await client.get(ADMIN, `/companies/${loser}/merge?into=${survivor}`);
    assert.match(preview.text, /name="take_phone" value="loser" checked/);
    assert.match(preview.text, /name="take_city" value="survivor" checked/);
    const posted = await client.post(ADMIN, `/companies/${loser}/merge`, {
      survivorId: survivor,
      expectedVersion: '1',
      take_phone: 'loser',
      take_city: 'survivor',
    });
    assert.equal(posted.status, 303);
    assert.match(posted.location ?? '', new RegExp(`^/companies/${survivor}\\?merged=`));
    const kept = await client.get(ADMIN, posted.location ?? '');
    assert.match(kept.text, /was merged into Harborview Marine Supply, LLC/);
    assert.match(kept.text, /Undo merge/);
    assert.match(kept.text, /216-555-0142/);
    const old = await client.get(ADMIN, `/companies/${loser}`);
    assert.equal(old.status, 303);
    assert.match(old.location ?? '', new RegExp(`^/companies/${survivor}\\?merged=`));
    const mergeId = (db.prepare('SELECT id FROM merges').get() as { id: string }).id;
    const undone = await client.post(ADMIN, `/companies/${survivor}/unmerge`, { mergeId });
    assert.equal(undone.location, `/companies/${loser}?unmerged=1`);
    assert.match((await client.get(ADMIN, undone.location ?? '')).text, /Merge undone/);
  } finally {
    client.close();
  }
});

test('the duplicates page counts only the deals the viewer can see and withholds Merge on hidden work', async () => {
  const world = buildWorld();
  const { db, actors, companyId } = world;
  const twin = run(db, ADMIN, 'company.create', {
    legalName: (
      db.prepare('SELECT legal_name AS n FROM companies WHERE id = ?').get(companyId) as {
        n: string;
      }
    ).n,
    confirmDuplicate: true,
  });
  const client = await startClient(db);
  try {
    const admin = await client.get(ADMIN, '/companies/duplicates');
    assert.match(admin.text, new RegExp(`/companies/${companyId}/merge`));
    const manager = await client.get(actors.northManager, '/companies/duplicates');
    assert.equal(manager.status, 200);
    assert.doesNotMatch(manager.text, new RegExp(`/companies/${companyId}/merge`));
    assert.doesNotMatch(manager.text, /East/);
    assert.match(manager.text, new RegExp(`/companies/${twin.id}/merge`));
    const refused = await client.get(
      actors.northManager,
      `/companies/${twin.id}/merge?into=${companyId}`,
    );
    assert.match(refused.text, /cannot see/);
    assert.doesNotMatch(refused.text, /East (deal|note|task)/);
  } finally {
    client.close();
  }
});

test('the picker offers the other records of the duplicate group first, and preselects the twin', async () => {
  const { db, survivor, loser } = pairOnPages();
  run(db, ADMIN, 'company.create', { legalName: 'Another Marine Company', city: 'Cleveland' });
  const client = await startClient(db);
  try {
    const picker = await client.get(ADMIN, `/companies/${loser}/merge`);
    assert.equal(picker.status, 200);
    assert.match(picker.text, /Same name/);
    assert.match(picker.text, new RegExp(`value="${survivor}"\\s+required\\s+checked`));
    assert.match(picker.text, /0 open deals/);
    assert.match(picker.text, /Typed in/);
    assert.doesNotMatch(picker.text, /Find another record to keep[^]*Another Marine Company/);
    const third = run(db, ADMIN, 'company.create', {
      legalName: 'Harborview Marine Supply LLC',
      city: 'Lorain',
      confirmDuplicate: true,
    });
    const three = await client.get(ADMIN, `/companies/${loser}/merge`);
    assert.match(three.text, new RegExp(`value="${third.id}"`));
    assert.doesNotMatch(
      three.text,
      /required\s+checked/,
      'with two others, neither is chosen for the admin',
    );
  } finally {
    client.close();
  }
});
