# Tableau

Settings, Tableau (admins only) pulls chosen Tableau reports into the CRM on a schedule. A report row is matched to a client by an exact key, its kept columns become facts on the client's page, and the relationship manager in Tableau becomes the official relationship manager in the CRM. The code is in `src/tableau/`, the commands in `src/commands/tableau-*.ts`, the pages in `src/http/pages/tableau-*.ts`, the tables in migration `0040_tableau.sql`. It uses Tableau's REST API with the built-in `fetch`, so it works the same against Tableau Server and Tableau Cloud, and it needs no new dependency and no AI.

## Connecting

Turn it on with the settings in `docs/configuration.md` (`CRM_TABLEAU=1`, `CRM_TABLEAU_URL`, `CRM_TABLEAU_SITE`, `CRM_TABLEAU_TOKEN_NAME`, `CRM_TABLEAU_TOKEN_SECRET`, optional `CRM_TABLEAU_API_VERSION`, default 3.19). The CRM signs in with a personal access token of a read-only service account, sends it as `X-Tableau-Auth`, signs in again once on a 401, waits at most 30 seconds, reads at most 50 MB and requires https except for localhost. A failed call becomes a plain sentence ("Tableau refused the sign-in. Check the token name and secret."). The startup log has one line: the server, the site and whether sign-in worked. The token is never logged or shown.

Demo mode has a built-in fake Tableau with three reports and two ready feeds. Nothing leaves the machine.

## Feeds

A feed is one report (view) with:

- the key column and what the key is: member number, tax ID or EIN, or account or loan number;
- optionally a link column (a member or loan number in the same row) that teaches the CRM which client a tax ID or account number belongs to;
- the relationship manager column, matched to a CRM user by the admin mapping table, then by exact email of an active user;
- the kept columns, each with a label, a kind (text, money, percent, number, date) and whether it shows on the company page and in reports. A column not listed is never stored;
- the role: "Relationship manager source" or "Information only", and a "primary source" flag that decides which of two manager feeds wins;
- `vf_` filters sent to Tableau, and a daily schedule (time, optional skip on weekends and holidays) plus a Sync now button.

Headers that look sensitive (account, routing, SSN, birth date) cannot be kept. A kept text cell that looks sensitive is dropped and counted as a row error. One active manager feed is allowed per key kind.

## What a sync does

A sync is a run: one import batch, with every row linked to `source_records`. The run page shows rows read, matched, changed, unchanged, unmatched, manager unknown, manager changed and errors; the last 20 runs are kept. A row that did not change since the last run is skipped. A changed value keeps the one before it and the date it was first seen. A duplicate key in one report is a row error. A report that lost a kept column stops the run and names the column. Only one run per feed at a time.

Matching is exact. Member numbers match `memberships.member_number`; loan numbers match `loans.loan_number` and then the borrower company. Tax IDs and account numbers match only through a link the CRM learned from a link column or an admin. Names and emails are never used to match a client. A row with no match is listed under "Unmatched"; an admin picks the company and the `tableauRow.link` command remembers it, and the next sync fills its facts.

## Sensitive keys

A tax ID or account number is never stored. The CRM keeps an HMAC-SHA256 fingerprint (`kind:normalized number`, keyed by `CRM_FINGERPRINT_SECRET`) and the last four digits, and shows only "•••• 1234". Production refuses to start without a secret of at least 32 characters. Changing the secret breaks every stored fingerprint, so the links must be learned again.

## Relationship manager

Tableau wins. The manager of a row on a manager feed becomes `companies.owner_id` on every sync, with the feed and run in the audit entry. Deal owners are not changed. `company.setOwner` on such a company answers 409 "Set in Tableau. Change it there; the CRM follows on the next sync." An admin can switch one company to "manage RM in the CRM", and sync then leaves it alone. A company whose row no longer appears shows "Not in the last Tableau sync (date)". The manager shows as "Relationship manager" in company lists, search and the company CSV.

## Where it shows

The company page has a "Book of business (Tableau)" panel with the latest value of each kept column, the change since last time and the as-of date, and an "Open in Tableau" link. A contact page shows a one-line summary of its company. Facts are directory data, open to everyone who can see the company, like the company itself (see `docs/teams.md`).

## Commands

`tableauFeed.create`, `tableauFeed.update`, `tableauRow.link`, `tableauCompany.manageRm`, `tableauRm.map` and `tableauRm.unmap` are admin only. `tableau.startRun`, `tableau.applyRows` and `tableau.finishRun` are internal: the sync runs them as `system:tableau`, and the JSON API refuses them.
