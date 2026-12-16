# Loans and key dates

Booked loans as the loan system knows them, their guarantors, and a computed view of upcoming dates. Credit decisions stay in the loan system; the CRM holds the relationship record.

## Data

- `loans`: borrower company (optional: a loan can wait for it), optional originating deal (a deal may book several loans), unique loan number, product, original amount, current balance with its as-of date, rate (basis points, entered as a percent), fixed or variable, index and margin, origination and maturity dates, payment frequency, collateral, SBA guaranty percent, status (`pending`, `booked`, `paid_off`, `charged_off`), closed date, officer, next annual review date.
- `loan_guarantors`: a contact or a company (exactly one), with an unlimited or limited guarantee; a limited guarantee carries its limit in cents.

## Commands

All run by admin, manager and banker; analysts read only.

- `loan.create`: status `pending` or `booked`; the officer defaults to the signed-in user.
- `loan.update` (versioned): terms, product, amount and status between pending and booked.
- `loan.updateBalance` (versioned): current balance and the date it is as of.
- `loan.close` (versioned): `paid_off` or `charged_off` with a closing date. A closed loan refuses further updates, balances and closes.
- `loan.bookFromDeal`: the deal must be won. Borrower, product and original amount (the deal's closed amount) are copied and `deal_id` is set; the other fields come from the input.
- `loan.linkBorrower` (versioned): gives a loan that has no borrower company its company. A loan that already has one is refused (409).
- `loan.create` accepts no borrower (import uses this). `loan.bookFromDeal` also takes custom loan fields, like `loan.create`.
- `loanGuarantor.add`, `loanGuarantor.remove` (versioned).

## Booking from a deal

The booking form copies the deal's company, product and closed amount. It prefills the rate and collateral from the deal's loan terms and shows the deal's term, amortization and purpose beside them (the loan has no columns for those).

## Pages

- `/loans`: loan number, borrower, product, balance (the original amount until a balance is entered), rate, maturity, officer and status. Filters: status (default active, pending and booked), product, officer (including mine) and maturing within 30, 60, 90, 180 or 365 days. Tiles total the loans shown. `/loans.csv` exports the same filtered list.
- Loans without a borrower company show a "Borrower not linked" pill in lists, panels and key dates. `/loans?borrower=unlinked` lists only those. On the loan page writers see "Link borrower company" (a company picker).
- `/loans/new`: the new loan form (custom loan fields included); `?companyId=` preselects the borrower. `?dealId=` shows the booking form when the deal is won, with the custom loan fields.
- The loan officer counts as the loan's owner for unlinking logged email from the loan (see mail.md).
- `/loans/:id`: the crumb reads "Companies / <borrower> / Loan <number>" when the borrower is linked (else "Loans / <loan>"). Under the title an action bar: Log a call and Add task (writers; they open the timeline's call form and the task quick-add), Email borrower (a `mailto:` to the first person at the borrower with a primary email, owners first; absent when nobody has one) and Prep (the borrower's prep sheet). Section links follow: Summary, Guarantors, Tasks, Timeline, Changes.
  - Summary: Current balance with an **Update balance** fold beside it (writers, open loans). Matures and Next annual review carry an "In N days" pill ("Today", or "N days overdue" in red); on an open loan writers get **Create task** (a folded task form linked to the loan, titled "Loan <number> matures" or "… annual review", due on the date or today when it has passed, returning to the loan with "Task added.") and, on a maturity with a borrower, **Start renewal deal** (`/deals/new` with the borrower, product, current balance, the maturity as expected close and the name "Renewal: Loan <number>"; deals have no kind field).
  - Guarantors (add and remove; a contact guarantor links to the contact), then the panels registered in `loanPanels` (tasks, timeline), then Changes: the loan's audit entries (the record changes panel used on companies, contacts and deals; managers and admins also get Viewed by, admins Redact).
  - Side column: Details (borrower, member number linking to the borrower's membership page, the open one first, officer, originating deal), then **Edit loan** with **Close this loan** under it (writers, open loans). Then People: the borrower's current, unarchived contacts (owners first, with role) and the loan's contact guarantors, each linking to the contact with `tel:` and `mailto:` links.
  - Writes from the page return with a notice: "Saved." (edit, link borrower), "Balance updated.", "Loan closed.", "Guarantor added.", "Guarantor removed."
- A Loans panel appears on company pages (borrower's loans and open total), deal pages (loans booked from the deal, and a link to book one while the deal is won) and contact pages (loans the contact guarantees).

## Key dates

`/key-dates` is computed from loans and memberships; there is no table. Writers see **Create task** on every row (`/tasks/new` with the title, a due date that is not past and the loan, company or contact filled in) and **Start renewal deal** on a maturity with a borrower (`/deals/new` with the company, product, current balance, name "Renewal: <borrower>" and the maturity as expected close).

- Loan maturities and annual review dates (`next_review_on`) of loans that are not closed.
- Membership anniversaries from `opened_on` of open memberships, from the first anniversary on. A membership opened on February 29 has its anniversary on February 28 in years that are not leap years.
- The window is 30, 60, 90 (default) or 180 days. Dates already past (maturities and reviews) are listed first as overdue. Filters: kind and responsible (mine). Loan dates belong to the loan officer; anniversaries to the owner of the member's company or contact.
- The Today page shows the signed-in user's next 30 days, at most ten, with a link to `/key-dates?owner=mine`.

## Teams

Loans are stamped with a unit (see teams.md) and every read goes through `visibleSql`.

- `/loans`, `/loans.csv`, the tiles and totals, the Loans panels on company, deal and contact pages, and the membership page list only loans the viewer's team can see. A loan outside the viewer's sight answers 404, like a missing one; so do its balance, close, edit and guarantor actions.
- The loan page links its originating deal only when the viewer can see that deal. Its People list comes from the shared directory (borrower contacts and the loan's own guarantors), never from a deal's people, and leaves out archived contacts. Its Changes panel is drawn only for a loan the viewer can see.
- Key dates list loan maturities and reviews only for visible loans. Membership anniversaries come from the shared directory and show to everyone.
- A loan number already used by another team's loan is still refused as a duplicate (409).
