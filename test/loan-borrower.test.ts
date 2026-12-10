import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from '../src/auth/actor.ts';
import { createSession, findSession } from '../src/auth/sessions.ts';
import { openDatabase } from '../src/db/connection.ts';
import { migrate } from '../src/db/migrate.ts';
import { seedDemo } from '../src/demo/seed.ts';
import { SYSTEM_SIGHT } from '../src/auth/sight.ts';
import { listKeyDates } from '../src/domain/key-dates.ts';
import { createApp } from '../src/http/app.ts';
import { runImport } from '../src/import/run.ts';
import { mayUnlinkEmail } from '../src/mail/message-access.ts';
import {
  ADMIN,
  ANALYST,
  BANKER,
  OTHER_BANKER,
  count,
  freshDatabase,
  run,
  statusOf,
} from './helpers.ts';
import { addCompany, addContact, addDeal } from './loan-fixtures.ts';

const LOAN = { product: 'term_loan', originalAmountCents: 5_000_000, status: 'booked' };

function unlinkedLoan(extra: Record<string, unknown> = {}) {
  const db = freshDatabase();
  const loan = run(db, BANKER, 'loan.create', { ...LOAN, loanNumber: 'WAIT-1', ...extra });
  return { db, loan };
}

async function call(db: DatabaseSync, actor: Actor, path: string, fields?: Record<string, string>) {
  const server: Server = createApp(db, 'entra', {
    entra: { tenantId: 'a', clientId: 'b', clientSecret: 'c', publicOrigin: 'http://x.test' },
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const token = createSession(db, actor.id);
    const csrf = findSession(db, token)?.csrfToken ?? '';
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const headers = { cookie: `crm_session=${token}` };
    const response = fields
      ? await fetch(`${base}${path}`, {
          method: 'POST',
          redirect: 'manual',
          headers: {
            ...headers,
            'content-type': 'application/x-www-form-urlencoded',
            'sec-fetch-site': 'same-origin',
          },
          body: new URLSearchParams({
            _csrf: csrf,
            idempotencyKey: crypto.randomUUID(),
            ...fields,
          }),
        })
      : await fetch(`${base}${path}`, { headers, redirect: 'manual' });
    return {
      status: response.status,
      text: (await response.text()).replace(/<datalist[\s\S]*?<\/datalist>/, ''),
    };
  } finally {
    server.close();
  }
}

test('loan.linkBorrower links once, is versioned, and refuses analysts and unknown companies', () => {
  const { db, loan } = unlinkedLoan();
  const acme = addCompany(db, 'Acme');
  const input = { id: loan.id, borrowerCompanyId: acme };
  assert.equal(
    statusOf(() => run(db, ANALYST, 'loan.linkBorrower', input, 1)),
    403,
  );
  assert.equal(
    statusOf(() => run(db, BANKER, 'loan.linkBorrower', input, 99)),
    409,
  );
  const missing = { id: loan.id, borrowerCompanyId: crypto.randomUUID() };
  assert.equal(
    statusOf(() => run(db, BANKER, 'loan.linkBorrower', missing, 1)),
    400,
  );
  assert.equal(run(db, BANKER, 'loan.linkBorrower', input, 1).version, 2);
  const row = db.prepare('SELECT borrower_company_id FROM loans').get();
  assert.equal(row?.borrower_company_id, acme);
  assert.equal(
    statusOf(() => run(db, BANKER, 'loan.linkBorrower', input, 2)),
    409,
  );
});

test('the loan page shows the pill and link action, and posting the form links the borrower', async () => {
  const { db, loan } = unlinkedLoan();
  const acme = addCompany(db, 'Acme');
  const page = await call(db, BANKER, `/loans/${loan.id}`);
  assert.equal(page.status, 200);
  assert.match(page.text, /Borrower not linked/);
  assert.match(page.text, /Link borrower company/);
  const analyst = await call(db, ANALYST, `/loans/${loan.id}`);
  assert.doesNotMatch(analyst.text, /Link borrower company/);
  const denied = await call(db, ANALYST, `/loans/${loan.id}/link-borrower`, {
    borrowerCompanyId: acme,
    expectedVersion: '1',
  });
  assert.equal(denied.status, 403);
  const posted = await call(db, BANKER, `/loans/${loan.id}/link-borrower`, {
    borrowerCompanyId: acme,
    expectedVersion: '1',
  });
  assert.equal(posted.status, 303);
  const after = await call(db, BANKER, `/loans/${loan.id}`);
  assert.doesNotMatch(after.text, /Borrower not linked/);
  assert.match(after.text, /Acme/);
});

test('the loans list marks and filters unlinked loans, and its CSV copes', async () => {
  const { db } = unlinkedLoan();
  const acme = addCompany(db, 'Acme');
  run(db, BANKER, 'loan.create', { ...LOAN, loanNumber: 'LINKED-2', borrowerCompanyId: acme });
  const all = await call(db, BANKER, '/loans?officer=');
  assert.match(all.text, /WAIT-1/);
  assert.match(all.text, /LINKED-2/);
  assert.match(all.text, /Borrower not linked/);
  const only = await call(db, BANKER, '/loans?officer=&borrower=unlinked');
  assert.match(only.text, /WAIT-1/);
  assert.doesNotMatch(only.text, /LINKED-2/);
  const csv = await call(db, BANKER, '/loans.csv?borrower=unlinked');
  assert.match(csv.text, /WAIT-1/);
  assert.doesNotMatch(csv.text, /LINKED-2/);
});

test('key dates, reports, the builder and task pickers handle a loan with no borrower', async () => {
  const { db } = unlinkedLoan({ maturityOn: '2026-12-20', nextReviewOn: '2026-12-15' });
  const dates = listKeyDates(db, { sight: SYSTEM_SIGHT, today: '2026-12-10', days: 90 });
  assert.ok(dates.some((entry) => entry.title === 'Borrower not linked'));
  for (const path of [
    '/key-dates',
    '/reports/maturities',
    '/reports/missing-fields',
    '/reports/builder?object=loans',
    '/tasks/new',
  ]) {
    const page = await call(db, BANKER, path);
    assert.equal(page.status, 200, path);
  }
  const maturities = await call(db, BANKER, '/reports/maturities');
  assert.match(maturities.text, /Borrower not linked/);
  const picker = await call(db, BANKER, '/tasks/new');
  assert.match(picker.text, /WAIT-1/);
});

test('the guarantor panel on a contact page renders an unlinked loan', async () => {
  const { db, loan } = unlinkedLoan();
  const contact = addContact(db, 'Pat Owner');
  run(db, BANKER, 'loanGuarantor.add', {
    loanId: loan.id,
    contactId: contact,
    guarantee: 'unlimited',
  });
  const page = await call(db, BANKER, `/contacts/${contact}`);
  assert.equal(page.status, 200);
  assert.match(page.text, /Borrower not linked/);
});

test('booking from a deal renders and saves custom loan fields', async () => {
  const db = freshDatabase();
  const field = run(db, ADMIN, 'customField.create', {
    object: 'loan',
    label: 'Covenant tier',
    kind: 'text',
  });
  const deal = addDeal(db, addCompany(db, 'Acme'), true);
  const page = await call(db, BANKER, `/loans/new?dealId=${deal}`);
  assert.match(page.text, /Covenant tier/);
  const booked = await call(db, BANKER, `/loans/book/${deal}`, {
    status: 'booked',
    [`cf_${field.id}`]: 'Tier 2',
  });
  assert.equal(booked.status, 303);
  const stored = db.prepare('SELECT value FROM custom_values').get();
  assert.equal(stored?.value, 'Tier 2');
  const direct = run(db, BANKER, 'loan.bookFromDeal', {
    dealId: deal,
    status: 'booked',
    custom: [{ fieldId: field.id, value: 'Tier 3' }],
  });
  const value = db.prepare('SELECT value FROM custom_values WHERE record_id = ?').get(direct.id);
  assert.equal(value?.value, 'Tier 3');
});

test('the loan officer may unlink an email from the loan; another banker may not', () => {
  const { db, loan } = unlinkedLoan();
  const link = { loan_id: loan.id };
  const may = (actor: Actor) => mayUnlinkEmail(db, actor, 'no-such-activity', link);
  assert.equal(may(BANKER), true);
  assert.equal(may(OTHER_BANKER), false);
  assert.equal(may(ADMIN), true);
  run(db, ADMIN, 'loan.update', { id: loan.id, ...LOAN, officerId: OTHER_BANKER.id }, 1);
  assert.equal(may(OTHER_BANKER), true);
  assert.equal(may(BANKER), false);
});

test('loan import links one match and imports zero or several matches unlinked with a warning', () => {
  const db = freshDatabase();
  addCompany(db, 'Acme Fabrication');
  addCompany(db, 'Twin Co');
  addCompany(db, 'Twin Co');
  const dir = mkdtempSync(join(tmpdir(), 'loan-import-'));
  const file = join(dir, 'loans.csv');
  writeFileSync(
    file,
    [
      'loan_number,borrower_member_number,borrower_name,original_amount,balance,rate,maturity,status,closed_on,officer_email',
      'I-1,,Acme Fabrication,"$10,000",,5,2030-01-01,active,,',
      'I-2,,Nobody Inc,"$20,000",,5,2030-01-01,active,,',
      'I-3,,Twin Co,"$30,000",,5,2030-01-01,active,,',
    ].join('\n'),
  );
  const options = { system: 'core', kind: 'loans', file, actor: ADMIN.id, reportDir: dir } as const;
  const dry = runImport(db, { ...options, commit: false });
  assert.equal(count(db, 'loans'), 0);
  assert.equal(dry.summary.warnings.length, 2);
  assert.deepEqual(dry.summary.errors, []);
  const result = runImport(db, { ...options, commit: true });
  const rows = db
    .prepare('SELECT loan_number, borrower_company_id AS b FROM loans ORDER BY loan_number')
    .all();
  assert.deepEqual(
    rows.map((row) => [row.loan_number, row.b !== null]),
    [
      ['I-1', true],
      ['I-2', false],
      ['I-3', false],
    ],
  );
  assert.deepEqual(result.summary.errors, []);
  assert.match(result.summary.warnings[0]?.message ?? '', /no company has that name/);
  assert.match(result.summary.warnings[1]?.message ?? '', /more than one company/);
  assert.equal(count(db, 'companies'), 3);
});

test('the demo seeds two loans waiting for a borrower company', () => {
  const db = openDatabase(':memory:');
  migrate(db);
  seedDemo(db, '2026-12-10');
  assert.equal(count(db, 'loans WHERE borrower_company_id IS NULL'), 2);
});
