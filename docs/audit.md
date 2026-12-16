# Audit report and export controls

Every command writes an audit row (who, when, command, record, before and after). `/admin/audit` reads them.

## The report

- `/admin/audit` is open to admins and managers. Analysts may open it too while an admin has ticked "Analysts may read the audit report" on `/admin/access`; bankers get the no-access page. The sidebar link (Settings, Audit report) is shown to admins and managers.
- Filters: show (Changes by people, which is the default, then Everyone including system, Exports only, Admin actions, Record views), from and to dates (the viewer's local day), user, record type, record id or name (matches the record id or text inside the stored before and after images), field changed (Owner, Stage, Amount, Rate, Expected close date, Team, Role) and "What was done". Entries are newest first, 50 to a page.
- "Changes by people" leaves out entries by `system:` actors (mail and calendar sync, enrichment, Tableau, housekeeping) and CSV downloads, so the report does not change because someone just downloaded a file. "Everyone, including system" brings both back. "Admin actions" lists entries made while the user held the admin role; "Exports only" lists `export.csv` entries.
- "What was done" lists a plain label for every command, grouped (Companies and people, Deals, Loans, Activities tasks and email, and so on), for example `deal.move` is "Moved a deal's stage". The labels live in `src/http/pages/command-labels.ts`; `test/command-labels.test.ts` fails when a registered command has none. The stored command name is kept in the database, the filter's value and the CSV's last column ("Command code").
- For anyone but an admin, the Record type and What was done lists offer only values that appear on entries the viewer may see, so neither names work done only in a walled team. Admins get every value.
- Columns: when (local time), who and their role at the time, what was done, record (linked for companies, contacts, deals, loans, tasks and referral sources) and the change: each changed field as `Label: before → after`, with owner and stage names and money formatted. Bookkeeping fields (lease tokens, hashes, keys, versions, ids, timestamps) are never shown. Team, wall and link commands read as sentences: "Walled Special Assets", "Linked Portfolio Review ↔ Special Assets (share)", "Unlinked ...", "Moved team ... under ...".
- `/admin/audit.csv` downloads the filtered result, one row per entry.
- Sight: admins see every entry. A manager sees the report for their own line: entries for deals, loans, tasks and other work stamped to a team they manage (their home team and the teams under it, not teams that are only visible to them through an open link), and entries made by people whose home team they manage. An analyst sees entries for work in their team sight and by people in teams they can see. For both, entries for unscoped records (directory, settings, teams, exports) stay in, entries for work that no longer exists, and for mailbox connections, mail, calendar sync and personal preferences, are left out, entries by system actors stay, and people outside the viewer's scope are missing from the User filter (their goals, settings and exports included).

## Record views

Opening a company, contact, deal, loan or member page, a company's meeting prep sheet (logged as a view of the company) or a stored mail message (`/activities/:id/message`, logged as a view of the activity) writes one row to `record_views` (`user_id`, `record_type`, `record_id`, `viewed_at`) through the internal command `recordView.log`. Nothing the page shows is kept. The server runs it after the page was answered with 200, so a refused or missing page logs nothing. A repeat by the same person on the same record within 10 minutes is not logged again. The command writes no audit row and no receipt (the gateway treats it like a heartbeat); `/api/commands` refuses it with 403.

- Record pages: on a company, contact or deal, admins and managers get two tabs on the Changes card, "Changes" and "Viewed by" (`?changes=viewed`): who opened the record, newest first, 100 at most. A manager sees only people in the teams they manage; a deal's Changes card is already limited to people who can see the deal. Bankers and analysts see no tab. Loan pages are logged but have no Changes card.
- Report: "Record views" under Show lists the same rows (what was done: "Opened a record page") under the same date, user, record type, name and sight filters. A manager sees only views by people in the teams they manage, of records in those teams or in the shared directory.
- Retention: the setting "Keep record views for (days)" on `/admin/access` (30 to 3650, default 730, two years). The daily housekeeping runs `recordView.prune` (system, admin, internal), which deletes older rows and writes one audit row with the count.

## Sign-in events

`signIn.event` (internal; `/api/commands` refuses it) writes one audit row, record type `sign_in_event`, for each of: a refused Entra sign-in (`refused`, with the reason `no_access`, `account_disabled` or `email_in_use`, the email from the token and the client address), a wrong demo access code (`demoCodeRefused`, with the client address; the typed code is never stored) and a sign-out (`signedOut`, by the person themselves, with the client address). Successful sign-ins are `user.signIn` rows. No token, code or password is written. The client address is the connection's, or the last `X-Forwarded-For` entry when the connection comes from a loopback or private address (the reverse proxy).

## Access review

`/admin/access-review` (admins; managers, bankers and analysts get 403, the CSV and the form too) lists every user, active or disabled: name and email, role, team, the walled teams they see into from outside their own (through a share link, or down a manager's line; "Every team" for an admin; "None" otherwise), last sign-in, created and a red "Inactive over 90 days" mark for an active user whose last sign-in, or creation when they never signed in, is more than 90 days ago. The top card shows the last review: "Reviewed by <name>, on <date>" and its note. **Mark reviewed** (an optional note, up to 1000 characters) runs `accessReview.mark` (admin only), which writes one audit row, record type `access_review`, with the reviewer's name, the note, and the number of people and inactive people at that moment; the audit report reads it as "Reviewed who has access (N people, M inactive over 90 days)". `/admin/access-review.csv` downloads the same list (gated and logged like every CSV). The link is under Settings, People and access, and on `/admin/access`.

## Retention

The retention schedule is a card on `/admin/access` (admins), one row `retention_schedule`, changed by `retention.update` (audited with before and after). Each period is "Keep until deleted by IT" (the default, stored as no value) or a number of months; the audit log's is at least 12 months. The daily housekeeping (`startDailyPrune`) applies what it can delete safely; the audit log, activities and notes are never deleted by the CRM: the card lists how many rows are past their period and the oldest date, for IT to act on.

| Data | Kept for | Where the rule is |
| --- | --- | --- |
| Audit log (every command's before and after, exports) | The schedule's period, never deleted by the CRM; the card counts entries past it | `retention_schedule.audit_log_months`, `auditPastPeriod` |
| Activities (notes, calls, meetings, tasks, timeline) | The schedule's period, never deleted by the CRM; the card counts activities whose date is past it. Archiving and hiding an activity keep the row | `retention_schedule.activities_months`, `activitiesPastPeriod` |
| Logged mail text (the stored body, and the excerpt on its timeline entry) | The schedule's period by the date sent. Past it, housekeeping runs `retention.clearMailBodies` (system, internal): the body is emptied and stamped `body_deleted_at`, the excerpt is removed, and one audit row records the count. The subject, sender, recipients and the entry stay; the stored message page says when the text was deleted. Unlinking a message from every record removes its activity; the stored copy stays | `retention_schedule.logged_mail_months`, `clearOldMailBodies` |
| Not-logged mail lists | 14 days, and at once when the mailbox is disconnected; shorter than any period, so not a setting | `UNLOGGED_KEEP_DAYS` |
| Record views | 2 years (730 days), changeable by an admin on `/admin/access` between 30 and 3650 days; or kept until deleted by IT when the schedule says so, and then housekeeping deletes none | `access_settings.record_view_keep_days`, `retention_schedule.record_views_until_it`, `pruneRecordViews` |
| Enrichment data (provider facts, source records, industry profiles, unacted Apollo contacts) | 365 days per provider by default; `CRM_<P>_RETAIN_DAYS` changes it; a value a banker accepted into the company stays | `src/enrichment/config.ts`, daily `enrichment.sweep` |
| Command receipts (idempotency) | 7 days | `RECEIPT_KEEP_DAYS` in `src/commands/mail-sync.ts` |
| Skipped-mail counts | 14 days | `SKIP_COUNT_KEEP_DAYS` |
| Tableau rows no longer in the feed | 30 days after they went stale (`CRM_TABLEAU_STALE_DAYS`); the newest 200 runs per feed | `src/tableau/prune.ts` |
| Database backups | The last 14 days and 8 weeks | `src/ops/backup.ts` |
| Uploaded import files (the raw CSV) | Deleted at a clean commit, else 24 hours after upload | `UPLOAD_KEEP_HOURS`, daily `sweepImportFiles` in `src/import/uploads.ts` |
| Import batch reports (`<batch>.json`) and failed-row files (`<batch>-failed-rows.csv`) | 7 days | `REPORT_KEEP_DAYS`, daily `sweepImportFiles` |

## Export log

Every signed-in route that answers a CSV file (lists, reports, saved reports, builder, vendors, prospect lists, audit), whatever its path, is gated and recorded: the route layer decides by the response, so a CSV route cannot skip the download setting or the log. It is recorded by the `export.csv` command after the file is built: one audit row with record type `export`, the path as its id, and the filters, the data row count and the user in the after image. The recorded filters are the decoded query string with any run of four or more digits shown as `[number]` (or `[withheld]` when the text still reads as account, routing or Social Security wording), so search text never stops a download and no such number is stored. `export.csv` is internal: `/api/commands` refuses it with 403, so only a real download writes the row. A failed or refused download writes nothing. `test/export-gate.test.ts` walks every route and fails when one answers CSV outside the gate.

## Access settings

`/admin/access` (admins) holds one row, `access_settings`, changed by `accessSettings.update`:

- Analysts may read the audit report (default off). Admins and managers always may; a manager's report is limited to their own line.
- Who may download CSV: managers, bankers, analysts (default all on). Admins always may. A role that may not gets the no-access page on every CSV route, and the Download CSV buttons are not drawn for it. `export.csv` itself refuses the role.
- Keep record views for (days): 30 to 3650, default 730.

The retention schedule (above) is a second form on the same page.
