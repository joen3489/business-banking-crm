# Admin guide

Admins do everything managers do (see the [manager guide](manager.md)) and also run the settings that need no developer: users, choice lists, custom fields, imports and the feature switches. Click the **Settings** heading in the sidebar (or Settings in your account menu) for the Settings index: every settings page, one line on what it does and who may use it. The Settings group in the sidebar is split into four parts: People and access (Users, Teams, Branches, Access, Audit report), Sales setup (Pipelines, Products, Choice lists, Custom fields, Holidays, Event settings), Outreach (Email templates, Sequences, Library settings) and Data (Imports, Tableau, Enrichment, Ask IT for).

Setting the CRM up for the first time? Follow the [onboarding and setup guide](onboarding.md): install, security settings, shaping it to the group, the import order, the go-live checklist and the rollout plan.

Journeys:

1. [Users and roles](#1-users-and-roles)
2. [Choice lists](#2-choice-lists)
   - [Products](#products)
3. [Custom fields](#3-custom-fields)
4. [Deal folder subfolders](#4-deal-folder-subfolders)
5. [Imports with a dry run](#5-imports-with-a-dry-run)
6. [Feature switches](#6-feature-switches)
7. [Health and appearance](#7-health-and-appearance)
8. [Teams](#8-teams)
9. [Audit report and export controls](#9-audit-report-and-export-controls)
10. [What admins cannot do](#10-what-admins-cannot-do)
11. [What is kept, and for how long](#11-what-is-kept-and-for-how-long)

## 1. Users and roles

**Goal.** The right people can sign in, with the right role.

**How roles work.** Roles come from Microsoft Entra, not from the CRM. IT creates four app roles in the CRM's Entra app: `CRM.Admin`, `CRM.Manager`, `CRM.Banker` and `CRM.Analyst`. Assigning an Entra group to an app role makes group membership drive CRM roles: adding or removing a person from the group changes their CRM role at their next sign-in, with no change in the CRM. A person with several roles gets the highest. A person with none sees "Your account has not been given access to the CRM".

**Steps.**

1. To give someone access, ask IT to add them to the right Entra group.
2. They sign in with Microsoft. Their account appears in **Settings**, **Users** at their first sign-in. Each person is one row with their name, email, role, team and last sign-in. Type in **Find a person** and click **Filter** to narrow the list by name, email, role or team.
3. To set a branch or team for a banker, click **Edit** on their row. The page holds **Set branch**, **Set team** and **Disable** or **Enable**, and ends with "Saved." (Branches are used in reports. Add them under **Settings**, **Branches** with **Add branch**.)
4. When someone leaves, click **Edit** on their row, then **Hand over work**, first: pick the receiving person, review the preview, tick **Deactivate this user in the same step** if wanted, and click **Hand over**. You cannot deactivate your own account this way. Then they are disabled as below.
5. To stop someone using the CRM, click **Edit** on their row, then **Disable**. They are signed out, and their Outlook connection is paused and its sign-in deleted. You cannot disable yourself. Click **Enable** to restore them. Also remove them from the Entra group. Do both: removing someone in Entra alone takes effect only at their next sign-in, up to 10 hours later, while **Disable** stops them on their next click.

**The first admin.** There is no setup screen and no default password. The first person to sign in who is assigned `CRM.Admin` becomes an admin. IT sets this up as part of [self-hosting](../self-hosting.md).

![Users and roles](img/admin-users.png)

**Tips.**

- Role changes in Entra take effect at the person's next sign-in.
- A sign-in refused with "This email is already linked to another Microsoft account; ask an admin." means the same email arrived from a different Microsoft account. Ask IT to look at the Entra user.

## 2. Choice lists

**Goal.** Change the options in pickers without a developer.

**Steps.**

1. Open **Settings**, **Choice lists**. The links at the top jump to a list; each list is one folded section that opens when you jump to it (and after you save a change in it). The lists are: Company types, Roles at a company, Deal roles, Product families, Lost reasons, Referral source kinds, Task types, Call outcomes, Payment frequencies, Deal folder subfolders, Prospect statuses, Vendor categories, Tickler kinds, Collateral types and Competing lenders.
2. To add an option, click **Add a choice** under the list, type the label and click the add button. It goes last.
3. To rename, click **Rename**. Records keep their value; only the label changes.
4. To reorder, click **Up** or **Down**.
5. To retire an option, click **Archive**, then **Yes, archive**. It disappears from pickers and filters for new work. Records that already use it keep it and show it, and reports keep its label.
6. An archived option moves to the foot of its card tagged Archived. Click **Restore** to bring it back (it goes last).

![Choice lists](img/admin-choices.png)

**Tips.**

- A choice marked **Used by the system** is named by the code (for example LLC, Decision maker, the lost reasons, Website). It can be renamed and moved but not archived.
- Under **Technical name** a choice shows the permanent key it is stored as. It is made once from the first label and never changes when you rename.
- Lost reasons describe the member's outcome. Do not add a reason that records a credit decision. Credit decisions stay in the loan system.
- "Vendor" is a company type, while "Broker" and "Borrower" are deal roles.
- **Competing lenders** is the list bankers pick from under **Which lender** when a deal is lost with "Chose another lender". Add the lenders your bankers meet most. Archiving a lender keeps it on old deals and in the Conversion report.

### Products

**Goal.** Say exactly what kind of deal each one is (SBA 7(a), investment real estate, merchant processing, a new deposit) and which pipeline it lives in.

1. Open **Settings**, **Products**. Products are grouped by family (SBA lending, Conventional lending, Commercial real estate, Deposits, Treasury and cash management, Cards, Merchant services, Other). Each row shows the pipeline its deals live in, what the deal amount means and whether it is lending.
2. To add one, open **Add a product** at the foot: name, family, pipeline, what the amount is (loan amount, expected balance, annual volume or annual fees) and **Lending** (lending products show loan terms on the deal and offer **Add the booked loan** after a win). Click **Add product**.
3. **Edit** changes any of these. **Up** and **Down** reorder within the family. **Archive** hides a product from new deals; deals that have it keep showing it. **Restore** brings it back.
4. Term loan, SBA 7(a) and Operating deposits are marked **Used by concept intake**: rename them freely, but they cannot be archived or moved to another pipeline.
5. **Archive** on a product first says how many open deals use it; they keep it, new deals cannot choose it. Managers change products too; only admins get **Edit the families**, since families are a choice list.
6. The families themselves are a choice list (**Choice lists**, Product families). **Settings**, **Pipelines** lists each pipeline's products.

### Relationship tiers

**Settings**, **Relationship tiers** sets how many days a company of each tier may go without a call, meeting or email before it shows as due for a touch. Rename or add tiers under **Choice lists**, Relationship tiers; the roles on a relationship team are the **Relationship team roles** list.

## 3. Custom fields

**Goal.** Record something the CRM does not have a place for.

Only admins define, rename, reorder and archive custom fields and choice lists; managers do not see these settings or their links, but they see and fill in the values on records. Each person has one CRM role, the highest of their Entra app roles, so someone given both CRM.Manager and CRM.Admin signs in as an admin and can edit fields (an admin can do everything a manager can).

**Steps.**

1. Open **Settings**, **Custom fields**. There is a card for Contacts, Companies, Deals, Loans and Referral sources.
2. On the card, click **Add a field**. Enter a Label, choose the Kind, optionally add Help text and tick **Flag as required**, then click **Add field**.
3. Kinds: Text, Long text, Number, Money, Percent, Date, Choice, Several choices, Yes or no, Person (staff).
4. A Choice or Several choices field gets its own card on **Choice lists** for its options.
5. The field now shows in a **More details** card on every record of that type. Bankers click **Edit more details** to fill it in.
6. **Rename** changes label, help or the required flag; **Up** and **Down** reorder; **Archive** hides it from record pages but keeps its values, history and report column. A field a stage requires cannot be archived; the message names the stage.
7. **Section on the record page** puts the field under a heading such as "SBA details" or "Treasury setup" in More details and on the forms (any record type; blank: none). As you type, the box offers the sections that record type already has, so a field joins an existing section without a spelling slip; type a new name to start one. **Up** and **Down** move a field within its section.
8. On a deal field, **Show in pipelines** and **Show for products** limit where it appears (none chosen: all deals). The line "Shows on: SBA lending · SBA 7(a), SBA 504" says where it shows. A deal must match both.
9. **Delete** removes a field nothing uses yet. While a record holds a value, a saved report or saved view uses it, or a stage requires it, the row says why it can't be deleted; archive it instead. The audit report keeps the deleted field's definition and choices, so it can be made again.

![Custom fields](img/admin-custom-fields.png)

**Tips.**

- A required field shows "Needed" on empty records but never blocks other edits.
- Each field is a column, filter and grouping in the report builder.
- New contact, company, deal and loan forms show the active fields; a required field must be filled when the record is created.
- Tick **Offer as a filter on the list page** to add the field to the filter form of that list, and **Show as a column on the list page** to add a column.
- The CSV exports of contacts, companies, deals, loans and referral sources add the same columns as the list, with the same formatting.
- A CSV import fills a custom field when a column header matches its label. Percent reads "51.5%" or "51.5"; Several choices reads labels separated by commas or semicolons.
- SBA guaranty percent, SBA loan number, SOP version and 504 debenture amount (SBA lending deals) and Treasury services (Deposits and treasury deals) come built in. Edit or archive them like any other field.
- When a deal moves to a product or pipeline a field does not apply to, its value is kept and shows under **Other saved fields** in More details.

### Archived stages and branches

An archived pipeline stage appears under **Archived stages** on its pipeline card in **Settings, Pipelines**; click **Unarchive** to bring it back. In **Settings, Branches** (admins), **Archive** removes a branch from the pickers while users and records that already hold it keep it; **Restore** brings it back.

## 4. Deal folder subfolders

**Goal.** Decide which subfolders "Create deal folder" makes, and so what the deal checklist asks for.

**Steps.**

1. Open **Settings**, **Choice lists** and find **Deal folder subfolders**. The starting values are Financials, Tax returns, Legal, Collateral and Correspondence.
2. Add, rename, reorder or archive them like any list.
3. New deal folders get one subfolder per active value, and the checklist on a deal lists the same values.

**Tips.**

- Existing folders are not changed. Only folders made afterwards get the new subfolders, though the checklist on any deal follows the current list.
- A checklist line reads Done when that subfolder holds at least one file.

**Team Library.** Set `CRM_MS_LIBRARY=1` (and, only if your security team prefers it, `CRM_MS_LIBRARY_SCOPE=Files.ReadWrite.All`) and restart; people reconnect Outlook once. Open `/admin/library`, then either search for the SharePoint site by name and pick its library, or paste the web address of the shared SharePoint library (or one folder in it) and click **Save library**; the page is linked from Team Library, and in Settings, as **Library settings**. Everyone then browses it with their own sign-in, so SharePoint permissions decide who sees what; someone without access sees "You don't have access to this folder in SharePoint". Share links follow the setting `CRM_SHARE_SCOPE`: `organization` (the default) or `users` (only named people). Anonymous links are never made.

## 5. Imports with a dry run

**Goal.** Load companies, contacts, deals, memberships and loans from CSV files, safely.

**Steps.**

1. Open **Settings**, **Imports**. Under **Import a file** choose what is in the file (companies, contacts, deals, memberships, loans, notes and calls and meetings, or tasks) and a CSV of up to 10 MB, then **Upload and check**. The file is checked as you, as a dry run: every row goes through the real checks and nothing is saved. IT can still run `npm run import` from the command line.
2. Read the warning first. If columns will not be read, or an expected column is not in the file, the top of the batch page says so, for example "7 of 10 columns will not be read". Do not commit a file with that warning until you know why. The page then shows the counts, duplicates, errors, warnings and dropped columns.
3. Fix the file until there are no errors. Every problem of a row is listed at once, with the row number, the HubSpot record ID and the name; **Download the failed rows (CSV)** gives you those rows to fix and upload again. On a long history file you can instead click **Leave out the refused rows** and confirm: the other rows are committed, and the batch page lists the rows left out under **Left out**; load them later from the failed rows file.
4. When the check is clean, click **Commit this import** and confirm. The commit uses the file you uploaded; if the file or the mappings changed since the check, it is refused and you upload again. The uploaded file is deleted after the commit, or 24 hours after upload, so commit the same day. The failed-rows file and batch report are deleted after 7 days; download the failed rows within the week.
5. Run in this order: companies, contacts, deals; memberships, then loans.

**Tips.**

- Import entries in the audit report read "Import by" and the admin who ran the import.
- Real files stay outside Git. Uploads are kept in the server's `data/imports` folder only until they are committed.
- **Undo this import.** For 30 days after a commit, the batch page has **Undo this import**. It archives every company, contact, deal, membership, loan, note, call, meeting and task the import created, in one step. If a later import added to its records (deals on its companies, notes on its deals), it is refused with the later files to undo first, for example "Undo deals4.csv (Dec 14, 2026) first". It is refused, with the records named, if a person has changed one or added a task, activity or deal to it. Records the import only updated are listed as "not undone: changed by this import", with their old values.
- **Owners need a user.** Owner columns match people who exist. For someone who has not signed in yet, use **Settings**, **Users**, **Pre-register a user** (below the list) (email, name, role, team); their first Microsoft sign-in claims that entry.
- The list of imports shows the file, who ran it, the kind, counts and status. Enrichment lookups are hidden; click **Include enrichment lookups** to see them.
- HubSpot's own export headers are read as they are (`Company Domain Name`, `Phone Number`, `State/Region`, `Contact owner`, `Deal Stage` and the rest listed in [import](../import.md)).
- Spreadsheet mess is forgiven where the meaning is clear: blank rows are skipped, `N/A`, `TBD` and `-` are read as empty with a warning, amounts such as `1.2M`, `250k` and `$1,200,000` are read, a range like `25-50` takes its lower bound, `12/31/26` is a US date and `Ohio` becomes `OH`. A negative amount is refused.
- `Create Date` becomes the record's created date, so created counts, conversion days and cycle time are true for migrated records.
- Only mapped columns are read. Others, including any that look like an SSN, tax ID, account or routing number, are dropped and listed.
- Rows that look like existing records are still created as separate records and listed under duplicates for a person to review. The CRM never merges automatically. To merge a pair yourself, open **Possible duplicates** from the Companies or Contacts list, click **Merge into…** on the record to retire, pick the record to keep (the other records of the same group come first, with owner, open deals, created date and source; when there is only one it is already chosen, so click **Continue**), choose the value to keep for each field that differs and click **Merge**. The retired record's deals, people, tasks, notes, loans and memberships move over, its old address leads to the kept record, and **Undo merge** in the notice works for 7 days while nothing has been added to the kept record.
- A row already imported is skipped on a re-run. A row whose values changed in the file is listed as changed on the batch page, with the old and new values, and a commit applies it. Fields a person edited in the CRM since the last import are kept and listed; add `--overwrite-crm-edits` to replace them.
- Under **Settings**, **Imports**, the mapping lists turn HubSpot lost reasons, products, owners, pipelines and stages into CRM ones. HubSpot's out-of-the-box stages are mapped for you (Appointment Scheduled to Discovery, Qualified To Buy to Application, Presentation Scheduled to Underwriting, Decision Maker Bought-In to Approved, Contract Sent to Closing, Closed Won to Booked, Closed Lost to Lost); change them if your pipeline differs. A lost reason or product with no mapping stops the run and is listed; a stage or pipeline with no mapping is an error on its row; an owner given as a name matches a user only when exactly one active user has that full name (case ignored), otherwise the row is refused and names the value: map it under **Owners** or use the email; an unknown owner email goes to you with a warning. Contacts take `Contact owner` the same way.
- A loan whose borrower name matches no company, or several, is imported with the borrower not linked and a warning on the batch page. Bankers link it from the loan page. Import the companies first to avoid this.
- A re-import also applies changed owners (through the owner mapping, contacts included; a company whose manager is set in Tableau keeps its owner, with a warning), a changed `Create Date`, stages of open deals, contact emails and phones (added as the primary, old ones kept) and company links (added, never removed). HubSpot association labels become deal roles through the **Deal contact roles** mapping; an unmapped label gives Other with a warning.
- To load a prospect list from a CSV of companies and contacts: `npm run import -- prospects "<list name>" <path> --as <owner email> --actor <your user id>`. Add `--commit` once the dry run looks right.
- **Bringing history across.** Load companies, contacts and deals first, then HubSpot's notes, calls, meetings and email summaries, then tasks. Each keeps its original date and owner and shows "Imported from HubSpot" on the timeline. A note with an account, routing or Social Security number is refused on its row and never stored; remove the number and upload again. Loading the same file twice adds nothing.
- Details: [import](../import.md).

## 6. Feature switches

**Goal.** Know which features are on and what IT must do to turn on the rest.

Outlook mail logging, files, calendar and sending are each switched on by IT, not in the CRM. Each is off until the credit union's security review approves its Microsoft permission. Bankers see a plain message while a feature is off.

| Feature         | What bankers get                                          | What it needs from IT                                                                                   |
| --------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Mail logging    | Email with known contacts logged on timelines             | `Mail.Read` approved in Entra, `CRM_MAIL_SYNC=1` and the `CRM_MAIL_KEY` secret set                      |
| Files           | OneDrive folders and the deal checklist                   | `Files.ReadWrite` approved, `CRM_MS_FILES=1`                                                            |
| Team library    | The shared SharePoint library and site picker             | `Sites.Selected` approved, `CRM_MS_LIBRARY=1`                                                           |
| Calendar        | Meetings on timelines, Upcoming meetings on Today         | `Calendars.Read` approved, `CRM_MS_CALENDAR=1`                                                          |
| Sending         | The Email button on records, templates                    | `Mail.Send` approved, `CRM_MS_SEND=1`                                                                   |

After IT turns a feature on, ask bankers to open **Outlook connection** and click **Reconnect** so their consent includes the new permission. Until they do, the page says "Reconnect Outlook to turn on files" (or calendar or sending). Mail logging keeps working meanwhile. See [self-hosting](../self-hosting.md) and [deploy](../deploy.md).

To check the state of mail logging, open **Outlook connections** at `/admin/outlook`: each banker, mailbox, status, paused reason, last success and last error. It shows status, never tokens or message text. For a banker who turned on the private Not logged list, an **Open** link shows that banker's list (sender, subject and date, read only; kept 14 days). A connection that says "Reconnect needed" means that banker must reconnect.

**Ask IT for.** **Settings**, **Ask IT for** (`/admin/ask-it`, linked from `/admin`) is one page to send to IT. Every change needs the CRM restarted.

| Ask IT for | Settings |
| --- | --- |
| Tableau | `CRM_TABLEAU=1`, `CRM_TABLEAU_URL`, `CRM_TABLEAU_SITE`, `CRM_TABLEAU_TOKEN_NAME`, `CRM_TABLEAU_TOKEN_SECRET` |
| Enrichment keys | `CRM_APOLLO=1` and `CRM_APOLLO_API_KEY`; `CRM_RELPRO=1`, `CRM_RELPRO_API_KEY`, `CRM_RELPRO_BASE_URL`; `CRM_VIQ=1`, `CRM_VIQ_API_KEY`, `CRM_VIQ_BASE_URL` |
| Mail | `Mail.Read` approved in Entra, `CRM_MAIL_SYNC=1`, `CRM_MAIL_KEY` |
| Files | `Files.ReadWrite` approved, `CRM_MS_FILES=1`; the team library also needs `CRM_MS_LIBRARY=1` |
| Calendar | `Calendars.Read` approved, `CRM_MS_CALENDAR=1` |
| Send | `Mail.Send` approved, `CRM_MS_SEND=1` |
| Backups | `CRM_BACKUP_DIR` and a scheduled `npm run backup`, or the Litestream settings |
| Restore drill | `npm run restore-drill` once a month; ask for the result |

After mail, files, calendar or send is turned on, bankers reconnect Outlook.

## 7. Health and appearance

- Today opens for admins on the whole organisation: team totals for every deal and activity, with Team pipeline and Team key dates first. **Mine | Team** above the tiles switches to your own work, which hides tiles that read zero.
- `https://<your CRM address>/healthz` shows whether the CRM is well: `ok`, whether the database answers, whether every migration has run, the time of the last mail sync and the version. It answers 503 when something is wrong. IT's monitor polls it (see [self-hosting](../self-hosting.md), section 10); when you are asked "is the CRM up", open it.
- Each person picks Light, Dark or System under their name menu. The choice is saved on the person's account, so it follows them to any browser (a browser cookie covers the sign-in page); System follows the computer's own setting.

## 8. Teams

**Goal.** Decide whose work each person sees. Everyone starts in the top team "All teams" and sees all work, so nothing changes until you act.

**Steps.**

1. Open **Settings**, **Teams**. The page lists every team in order, with its people and a **Walled** or **Archived** tag.
2. To add a team, use **Add a team beneath** on its parent. Rename, move or archive a team from its row. Teams nest up to six levels. A team can be archived once it has no active people and no active sub-teams.
3. To place a person, open **Settings**, **Users**, click **Edit** on their row, choose a team and click **Set team**. Their prospect lists, personal sequences and open tasks with no deal move with them. Tick **Move the deals and loans they own** to hand over their book too; otherwise their deals stay with the team.
4. To wall a team off, tick its wall box. A walled team stops seeing everyone else's work, and everyone else stops seeing it. Managers above the team still see it.
5. To reopen one pair of teams, make a **share** link between them. To keep two open teams apart, make a **block** link. Saving a pair that already has a link changes its effect; remove a link with its button.

**Tips.**

- Companies, contacts, members, referral sources and vendors stay one shared directory. Only work (deals, loans, notes, tasks, lists, sequences, folders) is hidden.
- Reassigning a deal to someone in another team moves the deal, its tasks, notes and folder to that team, and the previous team no longer sees it.
- A link cannot join a team to its own parent or sub-team, and it does not reach through another wall.
- Admins always see every team's work, and a record in a team someone cannot see answers "not found".

## 8a. Redacting sensitive text

The CRM refuses account, routing and Social Security numbers and birth dates in any text field. If one was stored before that, open the activity (or the company, contact or deal and its Changes panel), fold out "Redact a field", pick the field and give a reason. The text becomes `[redacted]` on the record and in its history; the redaction itself is logged with your name and the reason. See [sensitive data](../sensitive-data.md).

## 8b. Tableau

**Goal.** Pull the relationship manager and a few figures per client from Tableau.

**Steps.**

1. Open **Settings**, **Tableau**. If it says Tableau is not connected, IT sets the `CRM_TABLEAU*` settings first.
2. Choose **Add a feed**, pick a report, then the key column (member number, tax ID or loan number), the manager column and the columns to keep.
3. Open the feed and click **Sync now**. The run shows rows read, changed, unmatched and errors.
4. For each unmatched row, pick the company and save the link. The next sync fills its figures.
5. Where a manager's email is not a CRM user, add a mapping under **Managers**.

**Tips.**

- Under **Relationship manager mapping**, a Tableau name that exactly matches one active user's name shows **Map to <name>?**; click it to save the mapping. Nothing is mapped until you click.
- Tableau decides the relationship manager; the company's Owner box then says **Managed by Tableau**. To manage one company in the CRM instead, open the company and choose "manage RM in the CRM".
- A row that a successful sync no longer finds goes stale: it disappears from pages and reports, and is deleted after 30 days (`CRM_TABLEAU_STALE_DAYS`). The **Drift report** link at the top of the page shows where deals and Tableau disagree.
- Pick the report's money column that holds deposits as the **Deposits column**: the meeting prep sheet adds it up for its Room to grow flag (`docs/insights.md`). With none marked, that flag is skipped.
- Under **Product holdings** on a feed's page, pick the product family each column shows the client holds (for example Total deposits as Deposits). The company's share of basket, the Cross-sell gaps report and the prep sheet's "No treasury products" flag read it. Columns left on "Not a product holding" change nothing.
- Columns you do not keep are never stored; account numbers and tax IDs are kept only as a fingerprint and last four.

## 9. Audit report and export controls

**Goal.** Answer "who changed this, and who downloaded what" for an examiner or a manager.

**Steps.**

1. Open **Settings**, **Audit report**. Times appear on the credit union's clock (the header says "Times are Eastern"), the same as on Users, Imports and the Outlook pages. The report opens on **Changes by people**; **Everyone, including system** adds Outlook sync, enrichment, housekeeping and CSV downloads. Filter by dates, user, record type, a record's name or id, the field changed (Owner, Amount and so on) or **What was done** (plain words, grouped). **Exports only** shows CSV downloads; **Admin actions** shows what admins did, including team walls and links in plain words; **Record views** shows who opened a company, person, deal, loan or member page, a meeting prep sheet or a stored email. Refused sign-ins, wrong demo access codes and sign-outs appear as "Sign-in refused or signed out" with the reason and the client address.
2. Click **Download CSV** to take the filtered result.
3. Open **Settings**, **Access** to let analysts read the audit report (they see only work in their own team's sight), to choose which roles may download CSV and to set how many days record views are kept (default 730, two years). Admins always may download. A role that may not sees no download buttons and a no-access page on CSV links. Managers always read the audit report, limited to their own line.
4. On a company, person or deal page, the **Changes** card has a **Viewed by** tab: who opened that record, newest first.
5. Each quarter, open **Settings**, **Access review**. Check each person's role, team and the walled teams they see into; disable anyone marked **Inactive over 90 days** who should no longer have access (on **Users**), then click **Mark reviewed** with a note. The page shows "Reviewed by <you>, on <date>" at the top, and the audit report keeps it. **Download CSV** gives the examiner the list.
6. On **Settings**, **Access**, the **Retention schedule** card records the credit union's periods for the audit log, activities and notes, and logged mail text, and whether record views are kept until IT deletes them. Choose "Keep until deleted by IT" or a number of months. Housekeeping empties logged mail text past its period; it never deletes the audit log or activities, and the card shows how many are past their period so you can ask IT.

**Tips.**

- Every CSV download, including the audit report's own, is itself an audit entry with its filters and row count.

### Events

Settings, **Event settings** lists every event where the team met people. Rename an event, change its date or place, or archive it so it leaves the card form's picker. Anyone who can write adds a new event from the card form.

## 10. What admins cannot do

- Read another banker's mail, subjects, skipped mail or exclusions. Admins see connection status only.
- Connect or use another person's Outlook. Each banker connects their own.
- Open another banker's OneDrive folder through the CRM. The CRM reads files with the viewer's own sign-in.
- Change roles inside the CRM. Roles are managed in Entra.
- Send email as someone else. Bankers send from their own mailbox.
- See a banker's personal email templates.

Holidays: open Settings, Sequences, then "Holidays sequences skip" (`/admin/holidays`). Add a date and name, remove one, or click "Add US Federal Reserve holidays for <year>" for this year or next. Sequences count business days without weekends or these dates. A Sunday holiday moves to Monday; a Saturday holiday is not moved.

Sequences: see [sequences](../sequences.md).

## 11. What is kept, and for how long

Give this to an examiner who asks. "Kept until deleted by IT" means the CRM has no rule and never deletes it.

| Data | Kept for |
| --- | --- |
| Audit log | The retention schedule's period (until deleted by IT by default); never deleted by the CRM |
| Activities (notes, calls, meetings, tasks) | The retention schedule's period (until deleted by IT by default); never deleted by the CRM |
| Logged mail text | The retention schedule's period (until deleted by IT by default); past it the text is emptied, the subject and people stay |
| Not-logged mail lists | 14 days |
| Record views | 2 years by default; set on **Settings**, **Access** (30 to 3650 days), or kept until deleted by IT by the retention schedule |
| Enrichment data | 365 days per provider by default (`CRM_<P>_RETAIN_DAYS`); a value a banker accepted into the company stays |
| Command receipts and skipped-mail counts | 7 and 14 days |
| Tableau rows no longer in the feed | 30 days; the newest 200 runs per feed |
| Database backups | Last 14 days and 8 weeks |
| Uploaded import files | Until a clean commit, at most 24 hours |
| Import batch reports and failed-row files | 7 days |

The audit report, the record views and the retention rules are described in `docs/audit.md`.

## Document request starter lists and referral departments

- **Starter lists.** Under **Choice lists**, "Document requests: SBA lending", "Document requests: conventional lending" and "Document requests: commercial real estate" hold the items bankers can tick on a deal's **Document requests** card. Add, rename or archive items there.
- **Referral departments.** The **Referrals out** pipeline's products are the departments bankers refer to (Mortgage, Wealth management, Insurance, Retail banking, Card services). Edit them with the other products.
- **Promise check.** The daily job that prunes mail also runs the promised relationship check. It acts as "Promised relationship check" in the audit log.
- Stars and "For you" notices are private to each user and follow the same team visibility as the records they point to.

## Concentration limits and collateral types

- Settings, **Concentration limits** (managers and admins; managers also reach it from **Set limits** on the Concentration report) lists every product family, NAICS sector and collateral type. Type a limit in dollars beside a row and click **Save**; save an empty amount to remove it. The Concentration report then flags a row whose booked balance is over the limit or at 80% of it, or would pass it with the open pipeline. Every change is in the audit log.
- Settings, **Choice lists**, **Collateral types** holds the types bankers pick on loans and on a deal's loan terms. Rename, reorder, add or archive them like any list; Other cannot be archived.

## Ticklers and renewals

- Settings, **Choice lists**, **Tickler kinds** holds the kinds a banker picks when adding a tickler (annual financial statements, tax returns, insurance certificate and so on). Rename, reorder, add or archive them like any list; Other cannot be archived.
- Settings, **Loan settings** sets how many days ahead Today warns about loans maturing with no renewal started (default 120). Managers may change it too.
- **Relationship reviews run on a 12-month cycle.** A company's first review date is the earliest annual review date of its open loans. The CRM fills it in when a company with no review date gets a loan with an annual review date (added, imported, booked from a deal, linked to the company, or its review date changed); a loan held by a walled team never sets it, and a date already there is never replaced. Each time someone saves a review, the next one moves twelve months on from the date that was due, or twelve months from today when that date is more than a year past. Anyone can change the date by hand on the company's Relationship review card.
