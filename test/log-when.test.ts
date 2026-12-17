import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { mock, test } from 'node:test';
import { LOCAL_CSRF_TOKEN } from '../src/auth/actor.ts';
import { createApp } from '../src/http/app.ts';
import { BANKER, freshDatabase, run } from './helpers.ts';
import { steadyLogClock } from './sight-harness.ts';

const OPENED = Date.parse('2026-06-10T13:00:00.000Z');
const SAVED = Date.parse('2026-06-10T13:20:00.000Z');

type Client = {
  get: (path: string) => Promise<string>;
  post: (path: string, fields: Record<string, string>) => Promise<Response>;
};

async function withLocalApp(
  body: (client: Client, db: ReturnType<typeof freshDatabase>) => Promise<void>,
) {
  const db = freshDatabase();
  const server = createApp(db, 'local');
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const client: Client = {
    get: async (path) => (await fetch(base + path, { redirect: 'manual' })).text(),
    post: (path, fields) =>
      fetch(base + path, {
        method: 'POST',
        redirect: 'manual',
        headers: { origin: base },
        body: new URLSearchParams({
          _csrf: LOCAL_CSRF_TOKEN,
          idempotencyKey: crypto.randomUUID(),
          ...fields,
        }),
      }),
  };
  mock.timers.enable({ apis: ['Date'], now: OPENED });
  try {
    await body(client, db);
  } finally {
    mock.timers.reset();
    server.close();
  }
}

/** The prefilled When and its hidden copy in the first log form posting to `action`. */
function prefilled(page: string, action: string): { when: string; shown: string } {
  const form = page.slice(page.indexOf(`action="${action}"`));
  const end = form.indexOf('</form>');
  const inside = form.slice(0, end);
  return {
    when: /name="occurredAt"[^>]*value="([^"]*)"/.exec(inside)?.[1] ?? '',
    shown: /name="occurredAtShown"[^>]*value="([^"]*)"/.exec(inside)?.[1] ?? '',
  };
}

function occurredAt(db: ReturnType<typeof freshDatabase>, subject: string): string {
  const row = db.prepare('SELECT occurred_at FROM activities WHERE subject = ?').get(subject) as {
    occurred_at: string;
  };
  return row.occurred_at;
}

test('a When left as prefilled is stamped when Save is pressed, on every log form', async () => {
  await withLocalApp(async (client, db) => {
    const company = run(db, BANKER, 'company.create', { legalName: 'Acme Bakery LLC' }).id;
    const companyPage = await client.get(`/companies/${company}`);
    const forms = ['call', 'meeting', 'note'].map((kind) =>
      prefilled(companyPage, `/activities/log/${kind}`),
    );
    const quick = prefilled(await client.get('/activities/new?kind=call'), '/activities/log/call');
    for (const form of [...forms, quick]) {
      assert.match(form.when, /^\d{4}-\d\d-\d\dT\d\d:\d\d$/);
      assert.equal(form.shown, form.when, 'the hidden copy holds the prefilled minute');
    }
    mock.timers.setTime(SAVED);
    for (const [index, kind] of ['call', 'meeting', 'note'].entries()) {
      const { when, shown } = forms[index]!;
      const fields = { companyId: company, subject: `Untouched ${kind}`, occurredAt: when };
      const saved = await client.post(`/activities/log/${kind}`, {
        ...fields,
        occurredAtShown: shown,
      });
      assert.equal(saved.status, 303);
      assert.equal(occurredAt(db, `Untouched ${kind}`), new Date(SAVED).toISOString());
    }
    const fromMenu = await client.post('/activities/log/call', {
      companyId: company,
      subject: 'Untouched quick call',
      occurredAt: quick.when,
      occurredAtShown: quick.shown,
    });
    assert.equal(fromMenu.status, 303);
    assert.equal(occurredAt(db, 'Untouched quick call'), new Date(SAVED).toISOString());
  });
});

test('a When the banker changed is kept, and a bad When is still refused', async () => {
  await withLocalApp(async (client, db) => {
    const company = run(db, BANKER, 'company.create', { legalName: 'Acme Bakery LLC' }).id;
    const { shown } = prefilled(await client.get(`/companies/${company}`), '/activities/log/call');
    mock.timers.setTime(SAVED);
    const edited = await client.post('/activities/log/call', {
      companyId: company,
      subject: 'Earlier call',
      occurredAt: '2026-06-09T09:00',
      occurredAtShown: shown,
    });
    assert.equal(edited.status, 303);
    assert.equal(occurredAt(db, 'Earlier call'), '2026-06-09T13:00:00.000Z');
    const bad = await client.post('/activities/log/call', {
      companyId: company,
      subject: 'Bad call',
      occurredAt: 'yesterday',
      occurredAtShown: shown,
    });
    assert.notEqual(bad.status, 303);
    assert.equal(
      db.prepare("SELECT count(*) AS n FROM activities WHERE subject = 'Bad call'").get()?.n,
      0,
    );
  });
});

test('the sight harness blanks the prefilled minute and its hidden copy, nothing else', () => {
  const form = `<form action="/activities/log/call"><input name="occurredAt" type="datetime-local" value="2026-06-10T09:00" /><input type="hidden" name="occurredAtShown" value="2026-06-10T09:00" /></form>`;
  const edit = `<form action="/activities/abc/update"><input name="occurredAt" value="2026-06-10T09:00" /></form>`;
  assert.equal(
    steadyLogClock(form + edit),
    `<form action="/activities/log/call"><input name="occurredAt" type="datetime-local" value="NOW" /><input type="hidden" name="occurredAtShown" value="NOW" /></form>${edit}`,
  );
});
