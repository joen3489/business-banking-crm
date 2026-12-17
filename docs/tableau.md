# Tableau

Settings, Tableau (admins only) pulls chosen Tableau reports into the CRM on a schedule. A report row is matched to a client by an exact key, its kept columns become facts on the client's page, and the relationship manager in Tableau becomes the official relationship manager in the CRM. The code is in `src/tableau/`, the commands in `src/commands/tableau-*.ts`, the pages in `src/http/pages/tableau-*.ts`, the tables in migration `0040_tableau.sql` (run status `partial` in `0041_tableau_partial.sql`, stale rows in `0043_tableau_stale.sql`). It uses Tableau's REST API with the built-in `fetch`, so it works the same against Tableau Server and Tableau Cloud, and it needs no new dependency and no AI.

## Connecting

Turn it on with the settings in `docs/configuration.md` (`CRM_TABLEAU=1`, `CRM_TABLEAU_URL`, `CRM_TABLEAU_SITE`, `CRM_TABLEAU_TOKEN_NAME`, `CRM_TABLEAU_TOKEN_SECRET`, optional `CRM_TABLEAU_API_VERSION`, default 3.19). The CRM signs in with a personal access token of a read-only service account, sends it as `X-Tableau-Auth`, signs in again once on a 401, waits at most 30 seconds (for the whole answer, body included), reads at most 50 MB and requires https except for localhost. The configured address is reduced to its origin (scheme, host and port); an address with a username or password is refused at startup. A redirect from Tableau is never followed, so the token cannot be sent to another address. The report picker reads every page of views (1000 a page, at most 20 pages). A failed call, a timeout while the body streams in and an answer in a form the CRM does not know each become a plain sentence ("Tableau refused the sign-in. Check the token name and secret."). The startup log has one line: the origin and whether sign-in worked; the Tableau settings page shows the origin too. The token is never logged or shown.

Demo mode has a built-in fake Tableau with three reports and two ready feeds, and every demo build (`npm run demo`, the e2e runner and a hosted rebuild) syncs both once, so a fresh demo shows Tableau figures. Nothing leaves the machine. Its loan portfolio reports the same balance, maturity and manager as the CRM's first eleven demo loans (DL-1001 to DL-1011), except two on purpose: DL-1003 (Meridian Point Logistics) is $120,000 lower, and DL-1005 matures 210 days later, so the drift report lists exactly those two. Both sides read one table, `SEED_LOANS` in `src/demo/seed-data-work.ts`.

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

A sync is a run: one import batch, with every row linked to `source_records`. The run page shows rows read, matched, changed, unchanged, unmatched, manager unknown, manager changed and errors, with times in the configured time zone; the page lists the last 20 runs and housekeeping keeps the newest 200 of each feed. A row that did not change since the last run is skipped. A changed value keeps the one before it and the date it was first seen (in the configured time zone). A duplicate key in one report is a row error; on a manager feed both rows are refused. A report that lost a kept column, or has a column the feed reads twice, stops the run and names the column. Only one run per feed at a time.

Rows are stored in chunks of 400, each its own transaction. A run that stops after some chunks were committed ends as `partial` ("Stopped partway; the rows before the problem were applied") with the counts of what was applied; one that stops before any chunk is `failed` with zero counts. At startup, runs still `running` are marked failed ("Stopped when the CRM restarted"). A scheduled run that failed is retried once, an hour or more later the same day; a successful or partial scheduled run is done for the day. Sync now answers 409 for a paused feed.

Matching is exact. Member numbers match `memberships.member_number`; loan numbers match `loans.loan_number` and then the borrower company. Tax IDs and account numbers match only through a link the CRM learned from a link column or an admin. Names and emails are never used to match a client. A row with no match is listed under "Unmatched"; an admin picks the company and the `tableauRow.link` command remembers it, and the next sync fills its facts.

## Rows that leave the report

After a successful run (`ok`, not `partial` or `failed`), every row of that feed that the run did not see is marked stale, and the run's note says how many. A row refused for a bad key or manager cell counts as not seen. Stale rows stop showing on the company and contact pages, in the Book of business and drift reports, in the report builder and in the lists on the feed page, and the manager lock lapses for a company whose only live row of its source feed went stale: the manager stays as last set, the page says "Not in the last Tableau sync (date)", and it can be changed by hand. A stale row that returns in a later run is live again, with its facts. A partial or failed run marks nothing. A run that would leave less than half of the feed's live rows (and at least 10 rows unseen), such as an empty or newly filtered report, marks nothing either: its note says how many rows were missing and to check the report in Tableau.

The daily housekeeping runner (the one that prunes mail receipts) deletes stale rows after `CRM_TABLEAU_STALE_DAYS` (default 30; a value that is not a whole number from 1 to 3650 means 30), with their facts. Their `source_records` stay. It also deletes runs beyond the newest 200 of each feed; a row or manager source that pointed at a deleted run is moved to the oldest run kept. Both are the `tableau.prune` command, run as `system:tableau`.

## Sensitive keys

A tax ID or account number is never stored. The CRM keeps an HMAC-SHA256 fingerprint (`kind:normalized number`, keyed by `CRM_FINGERPRINT_SECRET`) and the last four digits, and shows only "•••• 1234". The secret must be set, at least 32 characters, whenever `NODE_ENV=production`, the sign-in mode is Entra, the public origin is not localhost, or `CRM_TABLEAU=1` runs against a real server; the server refuses to start without it. Only demo and test runs use a fixed development secret, and nothing hashes a key before the server has chosen its secret. Changing the secret breaks every stored fingerprint, so the links must be learned again.

## Relationship manager

Tableau wins. The manager of a row on a manager feed becomes `companies.owner_id` on every sync, with the feed and run in the audit entry. Deal owners are not changed. Two rows of one company that name different managers change nothing for that company and count one error ("rows name different managers"); rows that agree set the manager once. `company.setOwner` on such a company answers 409 "Set in Tableau. Change it there; the CRM follows on the next sync." That lock holds only while the company's source feed is active and a manager source and the manager it set is an active user; pausing the feed, making it information only or disabling the manager frees the company, in `company.setOwner`, in handover and on the company page. An admin can switch one company to "manage RM in the CRM", and sync then leaves it alone. `user.handover` leaves locked companies with their manager, reports how many in its result (`keptInTableau`) and shows "N companies kept: their manager is set in Tableau" on the handover page. A company whose row no longer appears shows "Not in the last Tableau sync (date)". The manager shows as "Relationship manager" in company lists, search and the company CSV.

## Where it shows

The company page has a "Book of business (Tableau)" panel with the latest value of each kept column, labelled with its feed ("Loan portfolio: Outstanding balance"), the change since last time and the as-of date, and an "Open in Tableau" link. The Owner box says "Managed by Tableau (<feed>)" in place of the Set owner form while the lock holds, with a link to the drift report for managers and admins; an admin can still switch the company to the CRM. A contact page shows a one-line summary of its company. Facts from a feed keyed by member number or tax ID are directory data, open to everyone who can see the company, like the company itself. Facts from a loan-keyed feed follow the loan's wall: a viewer who cannot see the loan (it sits in a team they cannot see) sees neither its facts nor its Open in Tableau link, on the company page or the contact page (see `docs/teams.md`).

## Product holdings

Settings, Tableau, a feed's page has a **Product holdings** card: each kept column with a product family picker (`holdingColumn.map`, admins; `holding_columns`, migration 0067, keyed by feed and column key so it survives a feed save). A company holds a family when a mapped column has a value other than empty or zero on a live row, or when it has a booked loan, the viewer sees, whose product is in the family (`src/domain/holdings.ts`). A column with no family changes nothing. Loan-keyed facts follow the loan wall. Holdings feed the Holds now column of share of basket (see [deals](deals.md#relationship-pipelines)), the Cross-sell gaps report and the prep sheet rule "No treasury products".

## Reports

The report builder offers each feed's kept columns marked "show in reports" on Companies, labelled "Tableau: Total deposits" (with the feed's name added when two feeds keep the same label). A client's value is the sum of its live rows for money and numbers, the average for a percent, and the latest for text and dates. Companies, Deals and Loans also offer "Relationship manager" (the company's official manager, `companies.owner_id`) as a column, filter and grouping.

The built-in Book of business report (`/reports/book-of-business`) has one row per relationship manager over their clients: the number of clients, the sum of each money column the feeds keep, open pipeline (deals, amount and weighted amount) and activity in the last 30 days. Each Tableau column carries its feed's name in a small second line (and in the CSV header, "Loan portfolio: Outstanding balance"), and a line under the table names each feed with the date its report last listed a client. "Open deals on their clients" counts deals by the client's relationship manager; the Today page's Team pipeline counts deals by deal owner, and the line under the table says so. A client is a member company, or a company a live Tableau row lists; archived companies are left out. Clicking a manager adds that manager's clients (`?rm=<user id>`, or `unassigned`). Its CSV is `/reports/book-of-business.csv` (`?section=clients&rm=...` for the drill), downloaded and logged through the same export rules as every other CSV.

Sums follow the loan wall: facts from a loan-keyed feed leave out any loan in a team the viewer cannot see, in the builder and in Book of business, by the same rule as the company page (`src/tableau/facts-sql.ts`). Open pipeline counts only deals the viewer sees, and activity counts only activities the viewer sees, so two viewers can see different totals for the same manager.

## Never synced

A feed with no finished sync (no `ok` or `partial` run) is never shown as $0: the Executive summary's Tableau totals and the Book of business columns read "Never synced", the legend names the feed "(never synced)", the feed list says "Never synced" where the last run would be, the feed page's unmatched rows say "Never synced", and the drift report's clients-not-in-the-feed section lists no client while no active manager feed has synced ("Never synced: the manager feed has not run yet, so no client is checked.").

## Drift report

`/reports/tableau-drift` (managers and admins; others get 403 and do not see it listed) shows where the CRM and Tableau disagree about who is in charge, with a CSV per section (`?section=deal-owner`, `not-in-feed`, `unmapped`, `changed`, `kept`). It is linked from Settings, Tableau and the manager guide.

- Open deals owned by someone other than the client's official manager, for companies whose manager Tableau set and that are not managed in the CRM. Only deals the viewer sees are listed.
- Clients with open deals that no live row of an active manager feed lists. Empty while no manager feed is active.
- Tableau manager values with no CRM user, by feed, with the number of rows.
- Companies whose manager the feed's latest sync (ok or partial) changed, from whom to whom.
- Companies whose manager is set in Tableau (the lock holds) and that stayed with a person whose book was handed over after Tableau named them, with the date of the handover.
- Loans that differ from Tableau (`?section=loans-differ`): an open CRM loan whose loan number a live row of a loan-keyed feed lists, where the outstanding balance or the maturity differs. The balance and maturity are the feed's kept money column whose label holds "balance" and kept date column whose label holds "matur". A balance counts as different when it is off by more than $1 and by more than 0.5% of the larger figure, so rounding and small interest postings are not listed. A maturity differs when the dates differ. Each row shows the CRM value and date (the loan's balance as-of date), the Tableau value, the date its report last listed the loan, and the feed. A loan the viewer cannot see (a team behind the loan wall) is never listed.
- Members in Tableau, prospects in the CRM (`?section=members-differ`): a live row of a member-number feed whose company is a Prospect in the CRM or has no open membership.

The same rule marks a loan wherever it is read: the company's Loans card and the loan page show "Differs from Tableau" with the Tableau value and the date, and the company's Tableau panel shows the same marker under the loan's figures. The meeting prep sheet names the source of a maturity in its talking point, "CRM loan record" or "Tableau loan portfolio, as of <date>", and when the two disagree the CRM line adds what the feed shows and its date.

## Manager mapping

`/admin/tableau` lists Tableau manager values that match no user. Beside each, "Map to <name>?" appears when exactly one active user's display name equals the value (case and surrounding spaces ignored); it runs `tableauRm.map` only when the admin clicks it. The demo seeds the mappings "priya nair" and "tom reyes" through that command.

## Commands

`holdingColumn.map`, `tableauFeed.create`, `tableauFeed.update`, `tableauRow.link`, `tableauCompany.manageRm`, `tableauRm.map` and `tableauRm.unmap` are admin only. `tableau.startRun`, `tableau.applyRows`, `tableau.finishRun`, `tableau.abandonRuns` (run at startup) and `tableau.prune` (daily housekeeping) are internal: the sync runs them as `system:tableau`, and the JSON API refuses them.
