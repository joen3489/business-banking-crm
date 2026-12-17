import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Actor } from '../src/auth/actor.ts';
import { sightOf } from '../src/auth/sight.ts';
import { settingsLinksFor } from '../src/http/nav.ts';
import { searchEverything } from '../src/http/pages/search.ts';
import { SETTING_NOTES } from '../src/http/pages/settings-index.ts';
import { GLOSSARY } from '../src/http/pages/terms.ts';
import { ADMIN, run } from './helpers.ts';
import { buildTeams } from './sight-harness.ts';
import { startClient } from './sight-client.ts';

test('every Settings page in the menu has a line on what it does and who may use it', () => {
  for (const role of ['admin', 'manager']) {
    for (const link of settingsLinksFor(role)) {
      const note = SETTING_NOTES[link.href];
      assert.ok(note?.what && note.who, `${role}: ${link.href}`);
    }
  }
});

test('Settings index: grouped for managers and admins, refused to bankers; the menu heading links to it', async () => {
  const { db, actors } = buildTeams();
  const client = await startClient(db);
  try {
    const manager = await client.get(actors.northManager, '/settings');
    assert.equal(manager.status, 200);
    for (const section of ['People and access', 'Sales setup', 'Outreach']) {
      assert.match(manager.text, new RegExp(`<h2>${section}</h2>`));
    }
    assert.match(manager.text, /<a href="\/admin\/pipelines">Pipelines<\/a>/);
    assert.match(manager.text, /Managers and admins\./);
    assert.doesNotMatch(manager.text, /href="\/admin\/imports"/);
    assert.match(manager.text, /<a class="nav-label-link" href="\/settings"\s+aria-current="page"/);
    assert.match(manager.text, /<a href="\/settings">Settings<\/a>/, 'the account menu');
    const admin = await client.get(ADMIN, '/settings');
    assert.match(admin.text, /<h2>Data<\/h2>[\s\S]*href="\/admin\/ask-it"/);
    assert.match((await client.get(ADMIN, '/admin')).text, /href="\/admin\/imports"/);
    const banker = await client.get(actors.northBanker, '/settings');
    assert.equal(banker.status, 403);
    assert.doesNotMatch((await client.get(actors.northBanker, '/')).text, /href="\/settings"/);
  } finally {
    client.close();
  }
});

test('Help holds the Glossary, which lists every word the CRM explains', async () => {
  const { db, actors } = buildTeams();
  const client = await startClient(db);
  try {
    const home = (await client.get(actors.northBanker, '/')).text;
    assert.match(home, /<summary class="nav-label">Help<\/summary>[\s\S]*?href="\/glossary"/);
    const page = await client.get(actors.northBanker, '/glossary');
    assert.equal(page.status, 200);
    for (const entry of Object.values(GLOSSARY)) {
      assert.ok(page.text.includes(`<dt>${entry.word.replaceAll("'", '&#39;')}</dt>`), entry.word);
    }
  } finally {
    client.close();
  }
});

function found(actor: Actor, db: Parameters<typeof sightOf>[0], text: string): string[] {
  return searchEverything(db, actor, sightOf(db, actor), text)
    .filter((group) => group.label === 'Go to')
    .flatMap((group) => group.hits.map((hit) => hit.title));
}

test('sight: search finds saved reports and dashboards by name, only those the person may open', () => {
  const { db, units, actors } = buildTeams();
  const definition = { schemaVersion: 1, object: 'deals', columns: ['name', 'company'] };
  run(db, actors.eastBanker, 'report.save', {
    name: 'Workout pipeline',
    shared: false,
    definition,
  });
  run(db, actors.northBanker, 'report.save', {
    name: 'Harbor pipeline',
    shared: false,
    definition,
  });
  run(db, actors.southBanker, 'report.save', { name: 'Shared pipeline', shared: true, definition });
  run(db, actors.eastManager, 'dashboard.create', {
    name: 'Workout board',
    sharedUnitId: units.east,
  });
  run(db, actors.northManager, 'dashboard.create', {
    name: 'North board',
    sharedUnitId: units.north,
  });
  const north = [
    ...found(actors.northBanker, db, 'pipeline'),
    ...found(actors.northBanker, db, 'board'),
  ];
  assert.ok(north.includes('Harbor pipeline'));
  assert.ok(north.includes('Shared pipeline'));
  assert.ok(north.includes('North board'));
  assert.ok(!north.some((title) => title.startsWith('Workout')), north.join(', '));
  const east = [...found(actors.eastBanker, db, 'workout')];
  assert.deepEqual(east.sort(), ['Workout board', 'Workout pipeline']);
  assert.ok(found(ADMIN, db, 'workout').includes('Workout pipeline'));
  assert.ok(found(actors.northManager, db, 'settings').includes('Settings'));
  assert.ok(!found(actors.northBanker, db, 'settings').includes('Settings'));
});
