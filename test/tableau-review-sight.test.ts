import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LOAN_HEADER, LOAN_VIEW, setup, sync } from './tableau-harness.ts';
import { startApp } from './tableau-http.ts';

const SPECIAL_ROW = 'SA-2001,x,Tom Reyes,"$987,654.00",9,2027-01-01';
const COMMERCIAL_ROW = 'DL-1002,x,Priya Nair,"$123,456.00",2,2027-01-01';

function loanCompany(db: ReturnType<typeof setup>['db'], loanNumber: string) {
  const loan = db
    .prepare('SELECT borrower_company_id AS company FROM loans WHERE loan_number = ?')
    .get(loanNumber) as { company: string };
  const contact = db
    .prepare('SELECT contact_id FROM company_contacts WHERE company_id = ? AND ended_on IS NULL')
    .get(loan.company) as { contact_id: string } | undefined;
  return { company: loan.company, contact: contact?.contact_id ?? '' };
}

test('loan facts follow the loan wall: a Commercial banker does not see a Special Assets loan on the company or contact page', async () => {
  const demo = setup();
  await sync(demo, demo.loanId, { [LOAN_VIEW]: [LOAN_HEADER, SPECIAL_ROW].join('\n') });
  const { company, contact } = loanCompany(demo.db, 'SA-2001');
  assert.ok(contact, 'the Special Assets borrower has a contact');
  const app = await startApp(demo);
  try {
    const priya = await app.signIn('priya');
    const page = await (await app.get(priya, `/companies/${company}`)).text();
    for (const hidden of [/987,654/, /Open in Tableau/, /SA-2001/, /Book of business/]) {
      assert.doesNotMatch(page, hidden);
    }
    const contactPage = await (await app.get(priya, `/contacts/${contact}`)).text();
    assert.doesNotMatch(contactPage, /987,654/);
    assert.doesNotMatch(contactPage, /Book of business \(Tableau\)/);
    for (const key of ['renee', 'omar', 'dana']) {
      const browser = await app.signIn(key);
      const seen = await (await app.get(browser, `/companies/${company}`)).text();
      assert.match(seen, /\$987,654\.00/, key);
      assert.match(seen, /Risk rating/, key);
      assert.match(seen, /Open in Tableau/, key);
      const seenContact = await (await app.get(browser, `/contacts/${contact}`)).text();
      assert.match(seenContact, /987,654/, key);
    }
  } finally {
    app.close();
  }
});

test('on a company with two loans, a banker sees the loan facts of the loan they may open and not the other', async () => {
  const demo = setup();
  const csv = [LOAN_HEADER, SPECIAL_ROW, COMMERCIAL_ROW].join('\n');
  await sync(demo, demo.loanId, { [LOAN_VIEW]: csv });
  const { company } = loanCompany(demo.db, 'DL-1002');
  const app = await startApp(demo);
  try {
    const priya = await app.signIn('priya');
    const page = await (await app.get(priya, `/companies/${company}`)).text();
    assert.match(page, /\$123,456\.00/);
    assert.match(page, /Open in Tableau/);
    assert.doesNotMatch(page, /987,654/);
    const renee = await app.signIn('renee');
    const all = await (await app.get(renee, `/companies/${company}`)).text();
    assert.match(all, /987,654/);
  } finally {
    app.close();
  }
});
