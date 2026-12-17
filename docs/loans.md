# Loans and key dates

Booked loans as the loan system knows them, their guarantors, and a computed view of upcoming dates. Credit decisions stay in the loan system; the CRM holds the relationship record.

## Data

- `loans`: borrower company (optional: a loan can wait for it), optional originating deal (a deal may book several loans), unique loan number, product, original amount, current balance with its as-of date, rate (basis points, entered as a percent), fixed or variable, index and margin, origination and maturity dates, payment frequency, collateral, SBA guaranty percent, status (`pending`, `booked`, `paid_off`, `charged_off`), closed date, officer, next annual review date.
- `loan_guarantors`: a contact or a company (exactly one), with an unlimited or limited guarantee; a limited guarantee carries its limit in cents.
- `loans.participation` (migration 0066): `sold` (the credit union sold part of the loan to other lenders) or `bought` (it bought part of a loan led by another lender), with `participation_share_bps`, the credit union's share (above 0% and below 100%). The loan's amounts and balance are the whole loan; total exposure and the concentration report count the credit union's share. A whole loan has neither.
- `loans.collateral_type` (migration 0066): the admin choice list "Collateral types" (real estate owner-occupied, real estate investment, equipment, receivables and inventory, vehicles, cash and securities, blanket lien, unsecured, other). The free-text `collateral` stays as the description. Migration 0066 filled the type of loans and deals already on file from the words of their collateral description (unsecured, blanket, receivables or inventory, equipment, vehicle, truck or fleet, certificate of deposit, cash collateral) or, for real estate, from the product (owner-occupied commercial real estate and SBA 504 as owner-occupied, investment real estate as investment); the rest stay without a type.
- `loan_ticklers` (migration 0063): a reporting requirement the banker collects or confirms: kind (the admin choice list "Tickler kinds": annual and interim financial statements, tax returns, insurance certificate, rent roll, borrowing base certificate, UCC continuation, site visit, other), frequency (`once`, `monthly`, `quarterly`, `annual`), next due date (empty once a one-time tickler is received), last received date and a note. A tickler records that a document was requested and received, never whether a covenant was met; that judgment stays in the loan system.
- `loans.renewal_outcome`: what became of the loan when it was closed out (`renewed`, `paid_off`, `other_lender`, `other`), or empty.
- `loan_settings` (one row): `renewal_lookahead_days` (30 to 365, default 120), how far ahead Today warns about maturities with no renewal started.

## Commands

All run by admin, manager and banker; analysts read only.

- `loan.create`: status `pending` or `booked`; the officer defaults to the signed-in user.
- `loan.update` (versioned): terms, product, amount and status between pending and booked. Terms include the collateral type and the participation with our share; a participation without a share, or a share of 0% or 100%, is refused (400). An import that updates a loan keeps both as they are.
- `loan.updateBalance` (versioned): current balance and the date it is as of.
- `loan.close` (versioned): `paid_off` or `charged_off` with a closing date, and optionally what became of it (renewed, paid off, moved to another lender, other). A closed loan refuses further updates, balances, closes and tickler changes.
- `loan.bookFromDeal`: the deal must be won. Borrower, product and original amount (the deal's closed amount) are copied and `deal_id` is set; the other fields come from the input.
- `loan.linkBorrower` (versioned): gives a loan that has no borrower company its company. A loan that already has one is refused (409).
- `loan.create` accepts no borrower (import uses this). `loan.bookFromDeal` also takes custom loan fields, like `loan.create`.
- `loanGuarantor.add`, `loanGuarantor.remove` (versioned).
- `loanTickler.add` (loan, kind, frequency, next due, note), `loanTickler.update` (versioned), `loanTickler.receive` (versioned; the received date; a recurring tickler moves its next due date on by one month, quarter or year from the due date, a one-time one ends; receiving an ended one is 409), `loanTickler.remove` (versioned).
- `loanSettings.update` (versioned; managers and admins): the renewal look-ahead window.
- The plain new-loan form (`POST /loans`) requires a borrower company ("Choose the borrower company.", 400); `loan.create` itself still accepts none, for import.

## Booking from a deal

The booking form copies the deal's company, product and closed amount. It prefills the rate and collateral from the deal's loan terms and shows the deal's term, amortization and purpose beside them (the loan has no columns for those).

## Pages

- `/loans`: loan number, borrower, product, balance (the original amount until a balance is entered), rate, maturity, officer and status. Filters: status (default active, pending and booked), product, officer (including mine) and maturing within 30, 60, 90, 180 or 365 days. Tiles total the loans shown. `/loans.csv` exports the same filtered list.
- Loans without a borrower company show a "Borrower not linked" pill in lists, panels and key dates. `/loans?borrower=unlinked` lists only those. On the loan page writers see "Link borrower company" (a company picker). On `/loans` a writer's pill is a link to the loan with that form open (`?add=link-borrower#link-borrower`). The loans list has a Columns chooser (Original amount and Balance as of can be added; see [directory](directory.md#columns)).
- `/loans/new`: the new loan form (custom loan fields included); `?companyId=` preselects the borrower. `?dealId=` shows the booking form when the deal is won, with the custom loan fields.
- The loan officer counts as the loan's owner for unlinking logged email from the loan (see mail.md).
- `/loans/:id`: the crumb reads "Companies / <borrower> / Loan <number>" when the borrower is linked (else "Loans / <loan>"). Under the title an action bar: Log a call and Add task (writers; they open the timeline's call form and the task quick-add), Email borrower (a `mailto:` to the first person at the borrower with a primary email, owners first; absent when nobody has one) and Prep (the borrower's prep sheet). Section links follow: Summary, Guarantors, Ticklers, Tasks, Timeline, Changes.
  - Summary: Current balance with an **Update balance** fold beside it (writers, open loans). Matures and Next annual review carry an "In N days" pill ("Today", or "N days overdue" in red); on an open loan writers get **Create task** (a folded task form linked to the loan, titled "Loan <number> matures" or "… annual review", due on the date or today when it has passed, returning to the loan with "Task added.") and, on a maturity with a borrower, **Start renewal deal** (`/deals/new` with the borrower, product, current balance, the maturity as expected close, the name "Renewal: Loan <number>" and `renewsLoanId`, so the deal is stored as this loan's renewal; shown only while no open or won deal renews the loan).
  - Summary also has a **Renewal** line under Matures ("Renewal in progress: <stage>" linked to the deal, "Renewal won", "Renewal in progress" for a deal the viewer cannot see, or a "No renewal started" pill); on a closed loan it shows the recorded outcome. **Close this loan** asks "What became of it" (optional).
  - Ticklers (after Guarantors): each tickler with its frequency and note, next due date with its "In N days" or overdue pill and last received date, overdue first. Writers on an open loan get **Mark received** (with the date, default today), **Edit** and **Remove** per row and **Add a tickler** below. Notices: "Tickler added.", "Marked received. Recurring ticklers moved on.", "Saved.", "Tickler removed."
  - Guarantors (add and remove; a contact guarantor links to the contact), then the panels registered in `loanPanels` (tasks, timeline), then Changes: the loan's audit entries (the record changes panel used on companies, contacts and deals; managers and admins also get Viewed by, admins Redact).
  - Summary also shows Collateral type and Participation ("Participation sold, our share 60.00%"). The edit and new-loan forms have Collateral type, Participation (None, Participation sold, Participation bought) and Our share (%); booking from a deal prefills the deal's collateral type.
  - Side column: Details (borrower, member number linking to the borrower's membership page, the open one first, officer, originating deal), then **Edit loan** with **Close this loan** under it (writers, open loans). Then People: the borrower's current, unarchived contacts (owners first, with role) and the loan's contact guarantors, each linking to the contact with `tel:` and `mailto:` links.
  - Writes from the page return with a notice: "Saved." (edit, link borrower), "Balance updated.", "Loan closed.", "Guarantor added.", "Guarantor removed."
- A Loans panel appears on company pages (borrower's loans and open total), deal pages (loans booked from the deal, and a link to book one while the deal is won) and contact pages (loans the contact guarantees).

## Key dates

`/key-dates` is computed from loans, ticklers, companies' next relationship reviews and memberships; there is no table of its own. Writers see **Create task** on every row (`/tasks/new` with the title, a due date that is not past and the loan, company or contact filled in) and **Start renewal deal** on a maturity with a borrower (`/deals/new` with the company, product, current balance, name "Renewal: <borrower>" and the maturity as expected close).

- Loan maturities and annual review dates (`next_review_on`) of loans that are not closed.
- Ticklers (kind "Tickler") of loans that are not closed, by next due date: "Loan <number>: <kind>", linking to the loan's Ticklers section.
- A maturity row says where its renewal stands, as on the loan page; **Start renewal deal** shows only when none is started.
- Relationship reviews (kind "Relationship review"): each company's `next_review_on`, one date for the whole relationship beside the per-loan annual reviews. Rows carry **Start review** instead of a renewal button. They belong to the company's relationship manager and list only companies whose manager is in a team the viewer sees (or that have none), so a manager's team view keeps to their line. See [directory](directory.md#annual-relationship-review).
- Membership anniversaries from `opened_on` of open memberships, from the first anniversary on. A membership opened on February 29 has its anniversary on February 28 in years that are not leap years.
- The window is 30, 60, 90 (default) or 180 days. Dates already past (maturities and reviews) are listed first as overdue. Filters: kind and responsible (mine). Loan dates belong to the loan officer; anniversaries to the owner of the member's company or contact.
- The Today page shows the signed-in user's next 30 days, at most ten, with a link to `/key-dates?owner=mine`.

## Teams

Loans are stamped with a unit (see teams.md) and every read goes through `visibleSql`.

- `/loans`, `/loans.csv`, the tiles and totals, the Loans panels on company, deal and contact pages, and the membership page list only loans the viewer's team can see. A loan outside the viewer's sight answers 404, like a missing one; so do its balance, close, edit and guarantor actions.
- The loan page links its originating deal only when the viewer can see that deal. Its People list comes from the shared directory (borrower contacts and the loan's own guarantors), never from a deal's people, and leaves out archived contacts. Its Changes panel is drawn only for a loan the viewer can see.
- Key dates list loan maturities, reviews and ticklers only for visible loans. Tickler routes check the loan first (404) and that the tickler is the loan's own (404).
- A renewal deal in a team the viewer cannot see is shown only as "Renewal in progress": no stage, link, name or amount. Membership anniversaries come from the shared directory and show to everyone.
- A loan number already used by another team's loan is still refused as a duplicate (409).

## Renewals

A deal that renews a loan carries `deals.renews_loan_id` (set by Start renewal deal; migration 0063 also linked earlier deals named "Renewal: Loan <number>" on that loan's borrower). Open and won deals count; lost and archived ones do not (`src/domain/renewals.ts`).

- Today shows **Maturing with no renewal started**: open loans maturing within the look-ahead window (Settings, Loan settings; default 120 days) or already past maturity, with no renewal deal, at most ten, each with **Start renewal deal** for writers. Bankers see loans they are officer of; the team view lists every loan the viewer sees.
- The Maturities report adds a Ticklers due table and a Renewal column on its detail rows; Pipeline and Forecast take a **Deals** filter: New money, Renewals or All (`?renewal=new|renewal`).
