import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addCompany } from './deal-helpers.ts';
import { ADMIN, BANKER, MANAGER, run, statusOf } from './helpers.ts';
import { csvLines, reader, start } from './reports-harness.ts';

const OUTLINE = 'Business overview:\n\nBanking today:\n\nNeeds:\n\nNext step:\n';

function memberCompany(db: Parameters<typeof run>[0], name: string): string {
  const id = addCompany(db, name);
  db.prepare("UPDATE companies SET lifecycle = 'member' WHERE id = ?").run(id);
  return id;
}

test('call report templates: managers and admins manage them, bankers cannot', () => {
  return start().then((harness) => {
    try {
      const { db } = harness;
      const made = run(db, MANAGER, 'callTemplate.create', {
        name: 'Prospect discovery',
        body: OUTLINE,
        callType: 'prospect',
      });
      assert.equal(
        statusOf(() => run(db, BANKER, 'callTemplate.create', { name: 'Mine', body: 'x' })),
        403,
      );
      assert.equal(
        statusOf(() => run(db, ADMIN, 'callTemplate.create', { name: 'prospect DISCOVERY' })),
        409,
      );
      run(
        db,
        ADMIN,
        'callTemplate.update',
        { id: made.id, name: 'Prospect discovery', body: OUTLINE, callType: null },
        1,
      );
      run(db, MANAGER, 'callTemplate.archive', { id: made.id }, 2);
      run(db, MANAGER, 'callTemplate.restore', { id: made.id }, 3);
      const audit = db
        .prepare("SELECT count(*) AS n FROM audit_log WHERE command LIKE 'callTemplate.%'")
        .get() as { n: number };
      assert.equal(audit.n, 4);
    } finally {
      harness.server.close();
    }
  });
});

test('Prospect discovery fills the notes on Log a call; saving logs a normal call with its type', async () => {
  const harness = await start();
  try {
    const { db } = harness;
    const template = run(db, MANAGER, 'callTemplate.create', {
      name: 'Prospect discovery',
      body: OUTLINE,
      callType: 'prospect',
    });
    const companyId = addCompany(db, 'Harbor Kiln Works');
    const get = reader(harness, BANKER);
    const page = await get(`/companies/${companyId}?template=${template.id}&add=log-call`);
    assert.equal(page.status, 200);
    assert.match(page.text, /<details class="add" id="log-call" open>/);
    assert.match(page.text, /<textarea name="body"[^>]*>\nBusiness overview:\n\nBanking today:/);
    assert.match(page.text, /<option value="prospect" selected>Prospect<\/option>/);
    assert.match(page.text, /Use template/);
    const quick = await get(`/activities/new?kind=call&template=${template.id}`);
    assert.match(quick.text, /Business overview:/);
    const after = await get(`/meetings/after?company=${companyId}&template=${template.id}`);
    assert.match(after.text, /Business overview:/);
    assert.match(after.text, /name="callType"/);
    const logged = run(db, BANKER, 'activity.log', {
      kind: 'call',
      subject: 'Discovery',
      body: OUTLINE.replace('Needs:\n', 'Needs:\nA line of credit for inventory.\n'),
      callType: 'prospect',
      companyId,
    });
    const row = db.prepare('SELECT kind, call_type FROM activities WHERE id = ?').get(logged.id);
    assert.deepEqual({ ...row }, { kind: 'call', call_type: 'prospect' });
  } finally {
    harness.server.close();
  }
});

test('the sensitive-number screen still refuses an account number under a heading', async () => {
  const harness = await start();
  try {
    const { db } = harness;
    const companyId = addCompany(db, 'Screened Co');
    const body = OUTLINE.replace(
      'Banking today:\n',
      'Banking today:\nOperating account number 4401 2219 8830 12 at another bank.\n',
    );
    assert.equal(
      statusOf(() => run(db, BANKER, 'activity.log', { kind: 'call', body, companyId })),
      400,
    );
  } finally {
    harness.server.close();
  }
});

test('a call with no type takes it from the company; notes take none', async () => {
  const harness = await start();
  try {
    const { db } = harness;
    const member = memberCompany(db, 'Member Co');
    const prospect = addCompany(db, 'Prospect Co');
    const typeOf = (id: string) =>
      (
        db.prepare('SELECT call_type FROM activities WHERE id = ?').get(id) as {
          call_type: string | null;
        }
      ).call_type;
    const call = (companyId: string, kind = 'call') =>
      run(db, BANKER, 'activity.log', { kind, subject: 'Hello', companyId }).id;
    assert.equal(typeOf(call(member)), 'existing_member');
    assert.equal(typeOf(call(prospect)), 'prospect');
    assert.equal(typeOf(call(member, 'meeting')), 'existing_member');
    assert.equal(typeOf(call(member, 'note')), null);
    const source = run(db, BANKER, 'referralSource.create', { kind: 'cpa', name: 'Lee CPA' });
    const viaSource = run(db, BANKER, 'activity.log', {
      kind: 'call',
      subject: 'Lunch',
      referralSourceId: source.id,
    });
    assert.equal(typeOf(viaSource.id), 'referral_source');
    assert.equal(
      statusOf(() =>
        run(db, BANKER, 'activity.log', {
          kind: 'note',
          subject: 'x',
          callType: 'review',
          companyId: member,
        }),
      ),
      400,
    );
  } finally {
    harness.server.close();
  }
});

test('Banker activity splits calls and meetings by type', async () => {
  const harness = await start();
  try {
    const { db } = harness;
    const member = memberCompany(db, 'Member Co');
    const prospect = addCompany(db, 'Prospect Co');
    const log = (fields: Record<string, unknown>) =>
      run(db, BANKER, 'activity.log', { kind: 'call', subject: 'Call', ...fields });
    log({ companyId: prospect });
    log({ companyId: prospect });
    log({ companyId: member });
    log({ companyId: member, callType: 'review' });
    const get = reader(harness, MANAGER);
    const rows = csvLines(
      (await get('/reports/activity.csv?from=2000-01-01&to=2099-12-31&section=call-types')).text,
    );
    assert.deepEqual(rows[0], [
      'Banker',
      'Prospect',
      'Existing member',
      'Referral source',
      'Review',
      'Not set',
      'Total',
    ]);
    const banker = rows.find((cells) => cells[0] === BANKER.name);
    assert.deepEqual(banker?.slice(1), ['2', '1', '0', '1', '0', '4']);
    const html = await get('/reports/activity?from=2000-01-01&to=2099-12-31');
    assert.match(html.text, /Calls and meetings by type/);
  } finally {
    harness.server.close();
  }
});

test('Settings, Call report templates is for managers and admins', async () => {
  const harness = await start();
  try {
    assert.equal((await reader(harness, MANAGER)('/admin/call-templates')).status, 200);
    assert.equal((await reader(harness, ADMIN)('/admin/call-templates')).status, 200);
    assert.equal((await reader(harness, BANKER)('/admin/call-templates')).status, 403);
  } finally {
    harness.server.close();
  }
});
