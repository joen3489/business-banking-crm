# CSV import

Companies, contacts, deals, notes, calls, meetings, email summaries and tasks (HubSpot exports) and memberships and loans (a core extract) load from CSV files, uploaded by an admin on `/admin/imports` or run on the command line. Real files stay outside Git; the command reads the path it is given and writes only to the database and to the ignored `data/imports/`.

## Uploading from Settings

An admin chooses a kind and a CSV file of at most 10 MB on `/admin/imports` (`POST /admin/imports/upload`, streamed to disk). The file is stored as `data/imports/uploads/<id>/<name>` (`CRM_IMPORT_DIR` moves `data/imports`), and the same run as the command line makes a dry run as the signed-in admin (`import:<admin id>`): the batch page shows counts, the dropped and missing column warning, every row error with its key and name, duplicates and a download of the failed-rows CSV. Every row goes through the ordinary commands, so the sensitive-number screen applies as on the command line.

- **Commit this import** (a confirm step names the counts) is offered when the dry run has no errors and no unmapped values. A dry run with refused rows (and no unmapped values) offers **Leave out the refused rows** instead: its confirm commits the other rows (`leaveOut=1`, `leaveOutRefused` in `runImport`, `--leave-out-refused` on the command line). The batch is `committed`, its summary holds `leftOutRows`, the batch page lists them under **Left out**, and they stay in the failed-rows file. It reruns the stored file with commit on. It is refused with 409 when the file's SHA-256 or the mapping lists (`import_mappings`) differ from what the dry run read, or when the dry run was already committed. A commit that fails keeps nothing; upload again.
- The stored file is deleted after a commit with no row errors and in any case 24 hours after upload (`import_uploads`). The daily housekeeping sweeps it (`sweepImportFiles`), and so does opening `/admin/imports`. The batch report and the failed-rows file are deleted 7 days after they were written, by the same daily sweep; download the failed rows within the week.
- The batch list shows file, kind, status, who, when and counts. Enrichment lookups (`source_dir_name = 'enrichment'`) are hidden unless `?enrichment=1` (Include enrichment lookups).

## Undo

`import.undo` (admin, one transaction) archives every company, contact, deal, membership, loan, activity and task whose first source version is in a committed batch no more than 30 days old (`import_undos` records it; a batch undoes once). Each archived record gets an audit entry whose `after` carries `archiveReason` "Undo of import <file>". Deals, loans, memberships, activities and tasks have `archived_at` for this: `visibleSql` hides archived deals, loans, activities and tasks everywhere, and membership lists, holders' panels, search and reports skip archived memberships. The loan or member number is suffixed `(undone <id>)` and the archived rows' `source_records` keys are renamed `undone:<batch>:<key>`, so the same file can be imported again.

When another import that is not undone added a row to one of its records (a deal, loan, membership, task or activity) or stored a later version of one of its rows, it is refused with 409 and one sentence naming those batches by file and finish date: "This import cannot be undone yet: later imports use its records. Undo deals4.csv (Dec 14, 2026) and activities2.csv (Dec 15, 2026) first." Rows of an undone import no longer count. Otherwise it is refused with 409, listing the records and why, when a created record has an audit entry from a person, a later import stored another version of its row, or a task, activity, deal, loan or membership was added to it by a person or by another import. Rows the batch only updated stay as they are; the batch page lists them as "not undone: changed by this import" with the value before and after.

## Running it

```
npm run import -- --system hubspot|core --kind companies|contacts|memberships|deals|loans|activities|tasks --file <path> [--commit] [--overwrite-crm-edits] --actor <admin email, user id or Entra object id>
```

- `hubspot` covers companies, contacts, deals, activities and tasks; `core` covers memberships and loans.
- The actor must be an active admin, given by email (any capitalisation), user id or Entra object id. A refusal says which part failed: no user matches, the user is not active, or the user is not an admin. Commands run as `import:<admin id>`, so the audit log and `created_by` show an import (the audit report and a record's Changes name it "Import by <admin name>"), and only an import actor may set `sourceRecordId`.
- Without `--commit` it is a dry run. It runs every row through the real commands inside a transaction, then rolls everything back. What remains is one `import_batches` row (status `dry_run`, summary JSON) and the report `data/imports/<batch id>.json` (summary plus the outcome of each row).
- With `--commit` the same run is kept in one transaction per file, and the batch becomes `committed`. If any row has an error nothing is kept and the batch is `failed`; fix the file and run again, or add `--leave-out-refused` to keep the other rows. Exit code is 1 when there are errors.
- Order matters for links: companies, then contacts, then deals (they find companies and contacts by the HubSpot record ID imported earlier); memberships, then loans; activities and tasks last, because they attach to companies, contacts and deals by those IDs.

## What each row becomes

Each kind has one mapping table in `src/import/mappings.ts` (source column, field, parser) and one resolver in `src/import/resolve.ts` (names and source keys to record ids). Every row calls the single command `import.row` (admin only), which runs the ordinary commands (`company.create`, `contact.create`, `membership.open`, `deal.create`, `loan.create` and the follow-ups below) and then links the new record to its `source_records` row.

| Kind        | Source columns                                                                                                                                             | Notes                                                                                                                                                       |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| companies   | Record ID, Company name, Domain, Phone, City, State, Postal code, Industry, Annual revenue, Number of employees, Company owner email, Create Date          | Owner is set from the owner mapping, an active user's email or one active user's exact full name (see Mappings).                                                                                         |
| contacts    | Record ID, First name, Last name, Email, Phone, Job title, Associated company record ID, Contact owner email, Create Date                                                                    | The first associated company that was imported becomes the contact's company and the others are linked as additional companies (role Other); an associated company ID that was not imported is named in a warning. Owner like companies (`Contact owner` or `Contact owner email`), otherwise unowned.                                                                                      |
| deals       | Record ID, Deal name, Pipeline, Deal stage, Amount, Close date, Associated company record ID, Associated contact record IDs, Deal owner email, Create Date | Pipeline and stage go through the pipeline and stage mappings, then match by name; an unmapped pipeline or stage is a row error that names the Imports page. Only the first of several associated company IDs (`;`) is the deal's company; the others are named in a warning. Optional `Product`, `Closed lost reason`, `Contact association labels` and `Referral source` columns are read too. The labels line up with the contact record IDs by position (separated by `;`) and go through the deal contact role mapping, or a role of the same name; an unmapped label gives role Other with a warning. The referral source must match exactly one active referral source by name (case ignored), otherwise the deal has none and the row warns; a won deal then opens the referral thank-you task as usual. The remaining columns go through the mappings below; with no product the deal is `other`. Origin is `import`. Every associated contact goes on the deal with its mapped role (Other by default), never merged on a shared email or name; the first is the primary contact. A Won stage wins the deal; a Lost stage loses it with the mapped reason (a missing reason is a row error), the HubSpot text stays in the source record and is not copied to the lost detail. |
| memberships | member_number, holder_type (company or person), holder_name, opened_on, closed_on, branch_code                                                             | The holder is found by exact normalized name; none or several is an error. The branch code is matched to a branch name.                                     |
| loans       | loan_number, borrower_member_number or borrower_name, original_amount, balance, rate, maturity, status, closed_on, officer_email                            | Status `active` means booked; closed statuses need closed_on. An optional `product` column goes through the product mapping, otherwise `other`. Officer defaults to the admin. A borrower name that matches exactly one company (normalized) links it; no match or several matches import the loan with the borrower not linked, with a warning in the report. No company is created and none is guessed.                                            |

Money becomes integer cents, rates basis points, dates ISO.

## History: notes, calls, meetings, email summaries and tasks

`--kind activities` and `--kind tasks` (or "Notes, calls and meetings" and "Tasks" on the upload form) bring HubSpot's engagement history across. Load them after the companies, contacts and deals they point to. Each row calls `import.row`, which writes an activity through `import.activity` (import actors only) or a task through `task.create`, then `task.complete` for a completed one.

| Kind       | Source columns                                                                                                                                              | Notes |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| activities | Record ID, Activity type, Activity date, Activity owner email, Subject, Body, Associated company record ID, Associated contact record IDs, Associated deal record IDs | Type is note, call, meeting or email (`NOTE`, `CALL`, `MEETING`, `EMAIL`, `Email summary`, `Incoming email`, `Logged email`; anything else is a row error). Date is required. A time without a zone is read on the CRM's clock (`CRM_TIME_ZONE`), a time with `Z` or an offset is kept as given, and a date alone is noon, so it shows on the right day. A subject or a body is required. Several IDs are separated by `;`. At least one named record must already be imported, otherwise the row is an error; IDs that were not imported are warnings. An email summary is an email activity with no stored message. |
| tasks      | Record ID, Title, Due date, Status, Task owner email, Notes, Associated company record ID, Associated contact record IDs, Associated deal record IDs        | Status Not started, In progress, Waiting, Deferred or Open is open; Completed, Complete or Done is done (any other word is a row error). A task links one company, one contact and one deal, the first of each; the others are named in a warning. |

Also accepted: `Type` and `Engagement type` (Activity type); `Date`, `Timestamp`, `Create Date` and `Created date` (Activity date); `Activity assigned to`, `Assigned to`, `Owner` and `Created by` (Activity owner email); `Title`, `Call title`, `Meeting name` and `Note title` (Subject); `Notes`, `Note body`, `Call notes`, `Meeting description` and `Description` (Body); `Task title`, `Task name` and `Subject` (task Title); `Due Date` and `Task due date`; `Task status`; `Task owner`, `Assigned to`, `Owner` and `Task assigned to`; `Body`, `Description` and `Task notes` (task Notes); and the same `Associated ... IDs` wordings as deals, with `Associated Deal IDs` and `Associated Deal ID`.

- **Date and owner stay.** An activity keeps the file's date (`occurred_at`) and its owner as the author (`created_by`); an owner value that matches no active user is the importing admin, with a warning, as for deals. The timeline and the activity page say "Imported from HubSpot" (`origin` is `import`). A task keeps its owner and due date; its created time is the import time.
- **Team walls.** An activity takes its owner's team and then, as every note, call or meeting does, the team of the first deal it is linked to, so history on a Special Assets deal stays in Special Assets. A task takes its deal's team, else its owner's. A task whose owner cannot see the deal's team is a row error ("That user cannot see the work this task belongs to").
- **Sensitive numbers are refused.** A subject, body, title or notes cell that looks like an account, routing or Social Security number, or a date of birth, is a row error with the usual message ("Body: this looks like a Social Security number. Remove it; the CRM never stores it."). Nothing of the row is stored: no activity, no `source_records` row, no audit entry. The failed-rows CSV and the batch summary write such a cell as `[withheld: ...]` and leave the row's name empty, so the number is not copied again. The uploaded file itself stays on disk until it is committed or 24 hours old (see Uploading).
- **Re-import.** The key is `activity:<Record ID>` or `task:<Record ID>` in `source_records`. A row whose content is unchanged is skipped as already imported, so the same file can be loaded twice. A row whose content changed is a warning ("history already in the CRM is not rewritten") and nothing changes.
- **Undo.** The batch's undo archives its activities and tasks like any other record. It is refused when a person hid an activity or changed or finished a task since. Undoing the companies, contacts or deals of a file that history points to is refused until the history batch is undone first ("has an activity added by someone else").

## Header names

Headers are matched ignoring capitalisation and extra spaces, so `Postal Code`, `Annual Revenue`, `Number of Employees`, `Create Date`, `Deal Stage`, `Close Date`, `Job Title` and `First Name` are read as they are. These other HubSpot wordings are read as the mapping's own column:

| Read as                         | Also accepted                                  |
| ------------------------------- | ---------------------------------------------- |
| Domain (companies)              | `Company Domain Name`, `Domain Name`           |
| Phone (companies, contacts)     | `Phone Number`                                 |
| State (companies)               | `State/Region`                                 |
| Company owner email             | `Company owner`                                |
| Contact owner email             | `Contact owner`                                |
| Deal owner email                | `Deal owner`                                   |
| Associated company record ID    | `Associated Company IDs`, `Associated Company ID` |
| Associated contact record IDs   | `Associated Contact IDs`, `Associated Contact ID` |

If a file has both a column and its alias, the first is read and the second is listed as not read.

### Columns that will not be read

When a file column is not read, or an expected column is not in the file, the dry-run output and the top of the batch page lead with a warning, for example "7 of 10 columns will not be read: Fax, Tax ID, ...". Expected columns are the key column and every column in the table above for companies, contacts and deals except `Create Date`, and the key and required columns for memberships and loans; each missing one is named. The batch list marks such batches "Columns dropped". Only mapped columns and custom field columns are read; the rest are never stored.

## Reading cells

- A row with every cell empty is skipped without an error and counted as a blank row.
- `N/A`, `NA`, `TBD`, `-` and `n/a` (any capitalisation) are read as empty, with a warning that names the column. An empty required cell is still an error.
- Amounts accept `$1,200,000`, `1,200,000.50`, `1.2M` and `250k`. A bracketed or minus amount such as `(15000)` is read as negative and refused with a clear message: no amount, revenue or balance can be negative.
- A number of employees that is a range such as `25-50` takes the lower bound, with a warning.
- Dates are `YYYY-MM-DD`, a timestamp that starts with one, or US month/day as `M/D/YYYY` or `M/D/YY` (`12/31/26` is 2026-12-31; two-digit years below 70 are 20xx). An impossible date is a row error.
- A US state name is stored as its two-letter code (`Ohio` becomes `OH`); text that is no US state stays as typed.
- Every cell problem of a row is collected before the row is reported. The batch page and the output list each problem with the row number, the source's record ID and the record's name. Names that resolve to nothing (a pipeline, stage or company on a deal) are reported together with the cell problems.
- When any row has an error, the run writes `data/imports/<batch id>-failed-rows.csv` beside the batch report and prints its path. It holds the row number, the problems, and the failed row's cells under the CRM's header names, so it can be fixed and run again. Columns that are not read are never copied into it.

## Source created date

`Create Date` (companies, contacts and deals) becomes the record's `created_at`, read like an activity date: a date alone is noon UTC, so it shows on that calendar day in every US time zone; a time without a zone is the CRM's clock; a `Z` or an offset is kept. It becomes `created_at`: the import runs the creating command at that time, so a deal's created event, a deal's first stage move, and `deals.created_at` all carry the source date. The reports read these columns: the conversion report counts created deals and measures days to close from `deals.created_at`; the banker activity report counts deals created by `deals.created_at`; the report builder's Created field reads `created_at`; the cycle-time report measures days in each stage from the `deal_events` times. A row without the date, or a blank one, keeps the import time. The audit log still records when the import ran. An open deal is placed in its stage at its created time, because HubSpot's date entered stage is not read. A later change to `Create Date` in the file is applied to the record's `created_at` (audited); a deal's created event and first stage move keep the time they had.

## Source records and re-runs

Each row writes a `source_records` row first (batch, system, file name, locator `row N`, key `<type>:<source id>`, SHA-256 of the row, the row as JSON payload) and the created record points back to it. A row whose system, key and hash match the latest stored version is skipped as already imported.

### Changed rows

A key that exists with different content is a changed row. The dry run lists it on the batch page under "Changed since the last import" with each field's last-imported value, the new value and the value in the CRM now. A commit applies it through `import.update`, which runs the ordinary update command (versioned, audited as the import actor) and stores the new row as another `source_records` version.

- Applied fields: companies (name, domain, phone, city, state, postal code, industry, revenue, employees, owner, create date), contacts (first name, last name, job title, email, phone, company link, owner, create date), deals (name, amount, close date, product, referral source, owner, stage, associated contacts) and loans (balance, rate, maturity, product). Another changed column (a pipeline, a company link on a deal) is reported as a warning and left alone.
- Owners (companies, contacts and deals) go through the owner mapping and `company.setOwner`, `contact.setOwner` or `deal.setOwner`; an owner value that matches no user leaves the owner as it is, with a warning. A company whose manager is set in Tableau keeps its owner, with a warning.
- A key that appears twice in one file with different content is a row error on the second occurrence. A file that returns to content an earlier import already stored is applied without a new stored version.
- A stage change on an open deal runs `deal.move`; a Won stage runs `deal.win` and a Lost stage runs `deal.lose` with the mapped lost reason, so a won deal with a referral source opens its thank-you task. A deal that is closed in the CRM, or in another pipeline, keeps its stage with a warning.
- A changed contact email or phone is added as a new contact method and made primary (`contactMethod.add`, `contactMethod.makePrimary`); the old one stays. A changed company record ID adds the missing link to that company with role Other; links are never removed. Contacts newly associated with a deal are added to it; none is removed.
- A changed row whose CRM values already match, or whose differences are only in columns a re-import does not apply, stores its new version without a change (`matched` in the summary) and stops showing as changed. A row held back for CRM edits is not stored.
- A field is applied only when the CRM still holds the value from the last import. If a person changed it, the whole row is held back and listed under "CRM edits kept"; the row stays changed on later runs. `--overwrite-crm-edits` applies such rows anyway for that run.
- A closed loan or deal cannot be updated; that row is an error.

### Mappings

Admins keep six mapping lists on `/admin/imports`: lost reasons, products, owners, deal contact roles, pipelines and stages. Each maps a source value (case and spacing ignored) to a CRM lost reason, a CRM product, an active user, a deal role, a CRM pipeline or a CRM stage (`importMapping.set` and `importMapping.remove`, admin only).

- Deal contact roles map HubSpot association labels to deal roles (see deals above).
- Pipelines map a HubSpot pipeline name to a CRM pipeline; a name that is not mapped is matched to a CRM pipeline of the same name. Stages map a HubSpot stage name to a CRM stage and are kept per CRM pipeline, so the same HubSpot stage can land in different stages of different pipelines (the target stage decides the pipeline it belongs to); an unmapped stage is matched to a stage of the same name in the deal's pipeline, otherwise the row is an error that names the Imports page. A migration ships defaults: the HubSpot pipeline `Sales Pipeline` maps to Commercial lending, and in Commercial lending `Appointment Scheduled` is Discovery, `Qualified To Buy` is Application, `Presentation Scheduled` is Underwriting, `Decision Maker Bought-In` is Approved, `Contract Sent` is Closing, `Closed Won` is Booked and `Closed Lost` is Lost. Admins can change or remove them.
- A lost reason or product that is neither mapped nor already the name of a CRM choice stops the run before any row is read. The batch page lists each value with its rows, and the run is an error. Map them and run again. Lost reasons record the member's outcome, never a credit decision.
- An owner value (the owner column may hold an email, a HubSpot owner id or a name) is looked up in the owner mapping, then as an active user's email, then as the full name of exactly one active user (case and outer spaces ignored). A name that matches no user, or several, refuses the row with "Owner "<value>" is not the full name of exactly one active user". An email or numeric owner id with no match assigns the record to the importing admin and adds a warning. Users are never created.

## Prospect lists

```
npm run import -- prospects <list name> <path> --as <owner email> --actor <admin> [--commit]
```

Columns: `Company name` (required), `Contact name` and `Contact email` (optional; an email needs a name). Others are dropped and listed. The list belongs to the user with the `--as` email (an active admin, manager or banker) and is created through `prospectList.create` when that user has no active list of the name; an archived list of that name is an error. Each row:

- A company is matched by normalized name only when exactly one company has it; none or several creates a new company, linked to its `source_records` row through `import.row`. Companies are never merged by an import.
- A contact is matched by email when one is given, otherwise by normalized name, only when exactly one contact has it; otherwise a new contact is created at the company. The row adds the contact to the list, or the company when there is no contact (`prospectEntry.add`). A record already on the list is counted as already on the list.
- Like other imports it is a dry run unless `--commit` is given, runs in one transaction, keeps nothing when any row has an error, and writes a batch and a report. The summary counts companies and contacts created and matched, entries added and records already on the list.

## Duplicates and sensitive columns

After two records are merged, `source_records` that pointed at the archived one point at the kept one, so a changed row for either source key updates the kept record and nothing recreates the archived one.

A row whose normalized company name or email matches an existing record, or an earlier row of the same file, is still created as its own record. It is listed under duplicates with the existing records by name, each linked to its company or contact page, and the earlier row numbers so a person can review it. `/companies/duplicates` lists them all. Nothing is merged unless an admin or manager merges them there (see [directory](directory.md)). A duplicate that matches a merged-away record is listed against the record it was merged into.

Only the key column and the mapped columns are read, hashed and stored (in `source_records.payload` and the report). Every other column is dropped and named under `droppedColumns`; the admin page marks the ones whose header looks like an SSN, TIN, tax ID, account number or routing number.

A quote opens a quoted field only at the start of a field; elsewhere it is literal text. Text after a closing quote, or a row whose cell count differs from the header, is a row error.

## Admin pages

`/admin/imports` (admin only) holds the upload form and lists batches with file, kind, status, counts and who ran them. `/admin/imports/:id` shows the summary as tables: counts, changed rows, kept CRM edits, unmapped values, duplicates, errors, warnings and dropped columns. The page also holds the mapping lists. When columns are dropped or expected columns are missing, a warning block leads the batch page. Errors show the row, the source record ID, the name and the message, and name the failed rows file.

## Teams

An import (from the command line or the page) runs as an `import:` actor with every unit in sight, so a row for a deal in any team is found and updated. Created work is placed by the stamping triggers: a deal with an owner in the file takes that owner's unit, one without lands in the root. Custom values written for a deal or loan follow it; saving a value for a record the actor cannot see is refused like a missing record (404). See `docs/teams.md`.

## Tableau

Tableau syncs are not listed under imports. An import row that sets the owner of a company whose manager comes from Tableau is a row error. See `docs/tableau.md`.
