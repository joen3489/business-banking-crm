# Tableau

Settings, Tableau (admins only) pulls chosen Tableau reports into the CRM on a schedule. A report row is matched to a client by an exact key, its kept columns become facts on the client's page, and the relationship manager in Tableau becomes the official relationship manager in the CRM. The code is in `src/tableau/`, the commands in `src/commands/tableau-*.ts`, the pages in `src/http/pages/tableau-*.ts`, the tables in migration `0040_tableau.sql` (run status `partial` in `0041_tableau_partial.sql`). It uses Tableau's REST API with the built-in `fetch`, so it works the same against Tableau Server and Tableau Cloud, and it needs no new dependency and no AI.

## Connecting

Turn it on with the settings in `docs/configuration.md` (`CRM_TABLEAU=1`, `CRM_TABLEAU_URL`, `CRM_TABLEAU_SITE`, `CRM_TABLEAU_TOKEN_NAME`, `CRM_TABLEAU_TOKEN_SECRET`, optional `CRM_TABLEAU_API_VERSION`, default 3.19). The CRM signs in with a personal access token of a read-only service account, sends it as `X-Tableau-Auth`, signs in again once on a 401, waits at most 30 seconds (for the whole answer, body included), reads at most 50 MB and requires https except for localhost. The configured address is reduced to its origin (scheme, host and port); an address with a username or password is refused at startup. A redirect from Tableau is never followed, so the token cannot be sent to another address. The report picker reads every page of views (1000 a page, at most 20 pages). A failed call, a timeout while the body streams in and an answer in a form the CRM does not know each become a plain sentence ("Tableau refused the sign-in. Check the token name and secret."). The startup log has one line: the origin and whether sign-in worked; the Tableau settings page shows the origin too. The token is never logged or shown.

Demo mode has a built-in fake Tableau with three reports and two ready feeds. Nothing leaves the machine.

## Feeds

A feed is one report (view) with:

- the key column and what the key is: member number, tax ID or EIN, or account or loan number;
- optionally a link column (a member or loan number in the same row) that teaches the CRM which client a tax ID or account number belongs to;
- the relationship manager column, matched to a CRM user by the admin mapping table, then by exact email of an active user;
- the kept columns, each with a label, a kind (text, money, percent, number, date) and whether it shows on the company page and in reports. A column not listed is never stored;
- the role: "Relationship manager source" or "Information only", and a "primary source" flag that decides which of two manager feeds wins;
- `vf_` filters sent to Tableau, and a daily schedule (time, optional skip on weekends and holidays) plus a Sync now button.

Headers that look sensitive (account, routing, SSN, tax ID) cannot be kept, and cannot be the key column of a member or loan number feed, the manager column or the link column; only a tax ID or account number feed may key on such a column, and then only as a hash. These screens run on every Tableau command except the three internal ones: manager mappings, filter values, feed and column names are refused when they hold an account, routing or Social Security number (report and column names themselves are not screened as prose). One active manager feed is allowed per key kind.

Cells are screened as they arrive, and a cell that fails is never stored or quoted. A key cell of a member or loan number feed or a manager cell that looks like an account, routing or Social Security number, or is longer than 200 characters, refuses its row. A kept text cell that looks sensitive is dropped, and so is a money or number cell that is a bare 9-digit or 12 to 17 digit integer; each is counted as a row error.

## What a sync does

A sync is a run: one import batch, with every row linked to `source_records`. The run page shows rows read, matched, changed, unchanged, unmatched, manager unknown, manager changed and errors, with times in the configured time zone; the last 20 runs are kept. A row that did not change since the last run is skipped. A changed value keeps the one before it and the date it was first seen (in the configured time zone). A duplicate key in one report is a row error; on a manager feed both rows are refused. A report that lost a kept column, or has a column the feed reads twice, stops the run and names the column. Only one run per feed at a time.

Rows are stored in chunks of 400, each its own transaction. A run that stops after some chunks were committed ends as `partial` ("Stopped partway; the rows before the problem were applied") with the counts of what was applied; one that stops before any chunk is `failed` with zero counts. At startup, runs still `running` are marked failed ("Stopped when the CRM restarted"). A scheduled run that failed is retried once, an hour or more later the same day; a successful or partial scheduled run is done for the day. Sync now answers 409 for a paused feed.

Matching is exact. Member numbers match `memberships.member_number`; loan numbers match `loans.loan_number` and then the borrower company. Tax IDs and account numbers match only through a link the CRM learned from a link column or an admin. Names and emails are never used to match a client. A row with no match is listed under "Unmatched"; an admin picks the company and the `tableauRow.link` command remembers it, and the next sync fills its facts.

## Sensitive keys

A tax ID or account number is never stored. The CRM keeps an HMAC-SHA256 fingerprint (`kind:normalized number`, keyed by `CRM_FINGERPRINT_SECRET`) and the last four digits, and shows only "•••• 1234". The secret must be set, at least 32 characters, whenever `NODE_ENV=production`, the sign-in mode is Entra, the public origin is not localhost, or `CRM_TABLEAU=1` runs against a real server; the server refuses to start without it. Only demo and test runs use a fixed development secret, and nothing hashes a key before the server has chosen its secret. Changing the secret breaks every stored fingerprint, so the links must be learned again.

## Relationship manager

Tableau wins. The manager of a row on a manager feed becomes `companies.owner_id` on every sync, with the feed and run in the audit entry. Deal owners are not changed. Two rows of one company that name different managers change nothing for that company and count one error ("rows name different managers"); rows that agree set the manager once. `company.setOwner` on such a company answers 409 "Set in Tableau. Change it there; the CRM follows on the next sync." That lock holds only while the company's source feed is active and a manager source and the manager it set is an active user; pausing the feed, making it information only or disabling the manager frees the company, in `company.setOwner`, in handover and on the company page. An admin can switch one company to "manage RM in the CRM", and sync then leaves it alone. `user.handover` leaves locked companies with their manager, reports how many in its result (`keptInTableau`) and shows "N companies kept: their manager is set in Tableau" on the handover page. A company whose row no longer appears shows "Not in the last Tableau sync (date)". The manager shows as "Relationship manager" in company lists, search and the company CSV.

## Where it shows

The company page has a "Book of business (Tableau)" panel with the latest value of each kept column, the change since last time and the as-of date, and an "Open in Tableau" link. A contact page shows a one-line summary of its company. Facts from a feed keyed by member number or tax ID are directory data, open to everyone who can see the company, like the company itself. Facts from a loan-keyed feed follow the loan's wall: a viewer who cannot see the loan (it sits in a team they cannot see) sees neither its facts nor its Open in Tableau link, on the company page or the contact page (see `docs/teams.md`).

## Commands

`tableauFeed.create`, `tableauFeed.update`, `tableauRow.link`, `tableauCompany.manageRm`, `tableauRm.map` and `tableauRm.unmap` are admin only. `tableau.startRun`, `tableau.applyRows`, `tableau.finishRun` and `tableau.abandonRuns` (run at startup) are internal: the sync runs them as `system:tableau`, and the JSON API refuses them.
