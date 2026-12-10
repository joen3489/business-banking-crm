import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { runCommand } from '../src/commands/index.ts';
import { close, get, post, signIn, start } from './files-harness.ts';
import type { Harness } from './files-harness.ts';

function actorOf(harness: Harness, email: string) {
  return harness.db
    .prepare('SELECT id, display_name AS name, role FROM users WHERE email = ?')
    .get(email) as { id: string; name: string; role: 'banker' };
}

test('a call logged from a deal names who was spoken to and finishes the chosen task', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  const dealId = harness.seed.deals[8] ?? '';
  const actor = actorOf(harness, priya.email);
  const task = runCommand(harness.db, actor, {
    command: 'task.create',
    idempotencyKey: randomUUID(),
    input: { title: 'Collect tax returns', type: 'document_request', ownerId: actor.id, dealId },
  }) as { id: string };
  const spoke = harness.db
    .prepare('SELECT contact_id FROM deal_contacts WHERE deal_id = ? LIMIT 1')
    .get(dealId) as { contact_id: string } | undefined;
  const contactId = spoke?.contact_id ?? harness.seed.contacts[8]?.[0] ?? '';
  const page = await (await get(harness, priya, `/deals/${dealId}`)).text();
  assert.match(page, /Spoke with/);
  assert.match(page, /Mark done: Collect tax returns/);
  const logged = await post(harness, priya, '/activities/log/call', {
    dealId,
    contactId,
    subject: 'Asked for the returns',
    callOutcome: 'connected',
    completeTaskId: task.id,
  });
  assert.equal(logged.status, 303);
  const links = harness.db
    .prepare(
      `SELECT l.deal_id, l.contact_id FROM activity_links l JOIN activities a ON a.id = l.activity_id
       WHERE a.subject = 'Asked for the returns'`,
    )
    .all();
  assert.ok(links.some((link) => link.contact_id === contactId));
  assert.ok(links.some((link) => link.deal_id === dealId));
  const done = harness.db.prepare('SELECT status FROM tasks WHERE id = ?').get(task.id);
  assert.equal(done?.status, 'done');
  await close(harness);
});

test('an unchecked task stays open when a call is logged', async () => {
  const harness = await start();
  const priya = await signIn(harness, 'priya');
  const dealId = harness.seed.deals[8] ?? '';
  const actor = actorOf(harness, priya.email);
  const task = runCommand(harness.db, actor, {
    command: 'task.create',
    idempotencyKey: randomUUID(),
    input: { title: 'Order appraisal', type: 'other', ownerId: actor.id, dealId },
  }) as { id: string };
  await post(harness, priya, '/activities/log/call', { dealId, subject: 'Quick check-in' });
  const open = harness.db.prepare('SELECT status FROM tasks WHERE id = ?').get(task.id);
  assert.equal(open?.status, 'open');
  await close(harness);
});
