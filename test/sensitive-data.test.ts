import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { ADMIN, BANKER, MANAGER, freshDatabase, run, statusOf } from './helpers.ts';
import { addCompany, addContact } from './loan-fixtures.ts';
import { startClient } from './sight-client.ts';

const SSN = 'Member SSN 123-45-6789';
const ACCOUNT = 'Deposit account number 0012345678';
const DOB = 'Owner DOB 04/12/1971';
const FINE =
  'Loan DL-1002 for $250,000, call 212-555-0187, ZIP 10001, review 2026-12-09, 3.5% rate';

type Fixture = { db: DatabaseSync; company: string; contact: string; deal: string; loan: string };

function fixture(): Fixture {
  const db = freshDatabase();
  const company = addCompany(db, 'Acme Bakery LLC');
  const contact = addContact(db, 'Pat Jones');
  const pipeline = db.prepare('SELECT id FROM pipelines WHERE key = ?').get('commercial') as {
    id: string;
  };
  const deal = run(db, BANKER, 'deal.create', {
    companyId: company,
    pipelineId: pipeline.id,
    product: 'term_loan',
  }).id;
  const loan = run(db, BANKER, 'loan.create', {
    borrowerCompanyId: company,
    product: 'term_loan',
    originalAmountCents: 100_000,
    status: 'booked',
    loanNumber: 'DL-1002',
  }).id;
  return { db, company, contact, deal, loan };
}

type Attempt = (text: string) => unknown;

function attempts(f: Fixture): Record<string, Attempt> {
  const { db } = f;
  const field = run(db, ADMIN, 'customField.create', {
    object: 'company',
    label: 'Remarks',
    kind: 'text',
  }).id;
  return {
    'activity.log': (text) =>
      run(db, BANKER, 'activity.log', { kind: 'note', body: text, companyId: f.company }),
    'activity.log subject': (text) =>
      run(db, BANKER, 'activity.log', { kind: 'call', subject: text, companyId: f.company }),
    'task.create title': (text) => run(db, BANKER, 'task.create', { title: text }),
    'task.create notes': (text) => run(db, BANKER, 'task.create', { title: 'T', notes: text }),
    'company.update': (text) =>
      run(db, BANKER, 'company.update', { id: f.company, legalName: 'Acme', notes: text }, 1),
    'contact.update': (text) =>
      run(
        db,
        BANKER,
        'contact.update',
        { id: f.contact, firstName: 'Pat', lastName: 'Jones', notes: text },
        1,
      ),
    'loan.update': (text) =>
      run(
        db,
        BANKER,
        'loan.update',
        {
          id: f.loan,
          product: 'term_loan',
          originalAmountCents: 100_000,
          status: 'booked',
          collateral: text,
        },
        1,
      ),
    'customValue.set': (text) =>
      run(db, BANKER, 'customValue.set', { fieldId: field, recordId: f.company, value: text }),
    'emailTemplate.create': (text) =>
      run(db, BANKER, 'emailTemplate.create', {
        name: 'T',
        scope: 'personal',
        subject: 'S',
        body: text,
      }),
  };
}

test('free-text commands refuse a Social Security number, an account number and a birth date', () => {
  const f = fixture();
  for (const [name, attempt] of Object.entries(attempts(f))) {
    for (const bad of [SSN, ACCOUNT, DOB]) {
      let status = 0;
      let message = '';
      try {
        attempt(bad);
      } catch (error) {
        status = (error as { status: number }).status;
        message = (error as Error).message;
      }
      assert.equal(status, 400, `${name} accepted: ${bad}`);
      assert.match(message, /: this looks like .*\. Remove it; the CRM never stores it\./);
    }
  }
});

test('the same commands accept amounts, loan numbers, phones, ZIP codes and plain dates', () => {
  const f = fixture();
  for (const [name, attempt] of Object.entries(attempts(f))) {
    assert.doesNotThrow(() => attempt(FINE), name);
  }
});

test('an import row holding a Social Security number is a row error and stores nothing', () => {
  const f = fixture();
  const before = (f.db.prepare('SELECT count(*) AS n FROM companies').get() as { n: number }).n;
  assert.equal(
    statusOf(() =>
      run(f.db, BANKER, 'company.create', { legalName: 'Notes Co', notes: 'SSN 123-45-6789' }),
    ),
    400,
  );
  const after = (f.db.prepare('SELECT count(*) AS n FROM companies').get() as { n: number }).n;
  assert.equal(after, before);
});

type AuditRow = { before_json: string | null; after_json: string | null };

function auditOf(db: DatabaseSync, type: string, id: string): AuditRow[] {
  return db
    .prepare(
      'SELECT before_json, after_json FROM audit_log WHERE record_type = ? AND record_id = ?',
    )
    .all(type, id) as AuditRow[];
}

/** An activity that held a bad note before the screen existed, then was edited once. */
function seededActivity(db: DatabaseSync, companyId: string): string {
  const made = run(db, BANKER, 'activity.log', {
    kind: 'note',
    subject: 'Call',
    body: 'ok',
    companyId,
  });
  const now = new Date().toISOString();
  db.exec(`UPDATE activities SET body = 'SSN 123-45-6789' WHERE id = '${made.id}'`);
  db.prepare(
    `INSERT INTO audit_log (at, actor_id, actor_role, command, record_type, record_id, before_json, after_json)
     VALUES (?, 'test-banker', 'banker', 'activity.update', 'activity', ?, ?, ?)`,
  ).run(now, made.id, '{"body":"ok"}', '{"body":"SSN 123-45-6789"}');
  return made.id;
}

test('record.redact rewrites the live row and every audit snapshot, and logs itself', () => {
  const { db, company } = fixture();
  const id = seededActivity(db, company);
  const reason = 'SSN typed by mistake';
  run(db, ADMIN, 'record.redact', { recordType: 'activity', recordId: id, field: 'body', reason });
  const live = db.prepare('SELECT body, version FROM activities WHERE id = ?').get(id) as {
    body: string;
    version: number;
  };
  assert.equal(live.body, '[redacted]');
  assert.equal(live.version, 2);
  const entries = auditOf(db, 'activity', id);
  const all = JSON.stringify(entries);
  assert.ok(!all.includes('123-45-6789'));
  assert.ok(all.includes('[redacted]'));
  const log = db
    .prepare("SELECT actor_id, after_json FROM audit_log WHERE command = 'record.redact'")
    .get() as { actor_id: string; after_json: string };
  assert.equal(log.actor_id, ADMIN.id);
  assert.ok(log.after_json.includes(reason));
  assert.ok(log.after_json.includes('body'));
  const marker = db.prepare('SELECT applied FROM audit_redactions').get() as { applied: number };
  assert.equal(marker.applied, 1);
});

test('record.redact reaches tasks, deals, companies, contacts, loans and custom values', () => {
  const f = fixture();
  const { db } = f;
  const task = run(db, BANKER, 'task.create', { title: 'Follow up', notes: 'fine' }).id;
  const field = run(db, ADMIN, 'customField.create', {
    object: 'company',
    label: 'Remarks',
    kind: 'text',
  }).id;
  run(db, BANKER, 'customValue.set', { fieldId: field, recordId: f.company, value: 'secret' });
  const cases: [string, string, string, string][] = [
    ['task', task, 'notes', 'tasks'],
    ['deal', f.deal, 'name', 'deals'],
    ['company', f.company, 'notes', 'companies'],
    ['contact', f.contact, 'notes', 'contacts'],
    ['loan', f.loan, 'collateral', 'loans'],
  ];
  for (const [recordType, recordId, name] of cases) {
    const reason = `cleanup ${recordType}`;
    const result = run(db, ADMIN, 'record.redact', { recordType, recordId, field: name, reason });
    assert.equal(result.id, recordId);
  }
  const loan = db.prepare('SELECT collateral FROM loans WHERE id = ?').get(f.loan) as {
    collateral: string;
  };
  assert.equal(loan.collateral, '[redacted]');
  run(db, ADMIN, 'record.redact', {
    recordType: 'custom_value',
    recordId: f.company,
    field: field,
    reason: 'cleanup',
  });
  const value = db.prepare('SELECT value FROM custom_values WHERE field_id = ?').get(field) as {
    value: string;
  };
  assert.equal(value.value, '[redacted]');
  const images = JSON.stringify(auditOf(db, 'company', f.company));
  assert.ok(!images.includes('secret'));
});

test('record.redact is admin only, checks the field and the record', () => {
  const { db, company } = fixture();
  const id = seededActivity(db, company);
  const input = { recordType: 'activity', recordId: id, field: 'body', reason: 'r' };
  for (const actor of [MANAGER, BANKER]) {
    assert.equal(
      statusOf(() => run(db, actor, 'record.redact', input)),
      403,
    );
  }
  assert.equal(
    statusOf(() => run(db, ADMIN, 'record.redact', { ...input, field: 'created_by' })),
    400,
  );
  assert.equal(
    statusOf(() => run(db, ADMIN, 'record.redact', { ...input, recordId: 'nope' })),
    404,
  );
  assert.equal(
    statusOf(() => run(db, ADMIN, 'record.redact', { ...input, reason: '' })),
    400,
  );
  const body = db.prepare('SELECT body FROM activities WHERE id = ?').get(id) as { body: string };
  assert.equal(body.body, 'SSN 123-45-6789');
});

test('the audit log still refuses every other update and any delete', () => {
  const { db, company } = fixture();
  const id = seededActivity(db, company);
  const attempt = (sql: string) => () => db.exec(sql);
  assert.throws(attempt("UPDATE audit_log SET command = 'x'"), /append-only/);
  assert.throws(attempt("UPDATE audit_log SET before_json = '{}'"), /append-only/);
  assert.throws(attempt('DELETE FROM audit_log'), /append-only/);
  run(db, ADMIN, 'record.redact', {
    recordType: 'activity',
    recordId: id,
    field: 'body',
    reason: 'r',
  });
  assert.throws(attempt("UPDATE audit_log SET before_json = '{}'"), /append-only/);
  assert.throws(attempt("UPDATE audit_redactions SET reason = 'x'"), /append-only/);
  assert.throws(attempt('DELETE FROM audit_redactions'), /append-only/);
  assert.throws(attempt('DELETE FROM audit_log'), /append-only/);
});

test('admins see a Redact a field form on an activity and the Changes panel; others do not', async () => {
  const f = fixture();
  const client = await startClient(f.db);
  try {
    const activity = run(f.db, BANKER, 'activity.log', {
      kind: 'note',
      subject: 'Hi',
      companyId: f.company,
    }).id;
    const asAdmin = await client.get(ADMIN, `/activities/${activity}`);
    assert.match(asAdmin.text, /Redact a field/);
    assert.doesNotMatch(
      (await client.get(BANKER, `/activities/${activity}`)).text,
      /Redact a field/,
    );
    assert.match((await client.get(ADMIN, `/companies/${f.company}`)).text, /Redact a field/);
    assert.doesNotMatch(
      (await client.get(MANAGER, `/companies/${f.company}`)).text,
      /Redact a field/,
    );
    const posted = await client.post(ADMIN, `/admin/redact/activity/${activity}`, {
      field: 'subject',
      reason: 'test',
    });
    assert.equal(posted.status, 303);
    const row = f.db.prepare('SELECT subject FROM activities WHERE id = ?').get(activity) as {
      subject: string;
    };
    assert.equal(row.subject, '[redacted]');
    const refused = await client.post(BANKER, `/admin/redact/activity/${activity}`, {
      field: 'subject',
      reason: 'test',
    });
    assert.equal(refused.status, 403);
  } finally {
    client.close();
  }
});
