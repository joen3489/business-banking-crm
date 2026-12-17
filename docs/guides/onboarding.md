# Onboarding and setup guide

This guide takes the credit union from "we bought it" to "25 people use it every day". Part one is for IT and the first admin: install, secure, shape and fill the CRM. Part two is for the business: roll it out, train each role and check that it is working.

Each step names the setting, page or button to use. Where a step has a longer page of its own, the guide links to it.

Contents:

- Part one: setting it up
  1. [What you need before you start](#1-what-you-need-before-you-start)
  2. [Install and first boot](#2-install-and-first-boot)
  3. [Security settings to confirm](#3-security-settings-to-confirm)
  4. [Shape it to the group](#4-shape-it-to-the-group)
  5. [Bring in the data](#5-bring-in-the-data)
  6. [Connect mail and calendar](#6-connect-mail-and-calendar)
  7. [Go-live checklist](#7-go-live-checklist)
- Part two: onboarding the team
  8. [Rollout plan by week](#8-rollout-plan-by-week)
  9. [First day for each role](#9-first-day-for-each-role)
  10. [Training sessions, 45 minutes per role](#10-training-sessions-45-minutes-per-role)
  11. [How to tell it is working after 30 days](#11-how-to-tell-it-is-working-after-30-days)
  12. [Where to get help](#12-where-to-get-help)

# Part one: setting it up

## 1. What you need before you start

### Hosting

The CRM is one Node process and one SQLite database file. It must run as a single instance on a disk of its own; it never runs twice against the same file. For 25 people, 2 vCPU, 4 GB of memory and 20 GB of disk are enough.

| Choice | When to pick it | Guide |
| --- | --- | --- |
| Internal virtual machine with Docker | The standard install: one container from `deploy/Dockerfile`, started with `deploy/docker-compose.yml`. | [Self-hosting](../self-hosting.md), section 2 |
| Internal Linux VM with Node 24 and systemd | IT prefers a plain service to a container. | [Self-hosting](../self-hosting.md), section 3 |
| Railway | The pilot service on fictional data. Real member data waits for the vendor and security review. | [Deploy](../deploy.md) |

Section 11 of [self-hosting](../self-hosting.md) has a hosting decision checklist (data residency, backups, patching, network, cost) that compares an internal VM with two Azure options. Fill it in and record the decision before any real member data goes in.

### A Microsoft Entra app registration

An Entra administrator registers the app once (section 6 of [self-hosting](../self-hosting.md)). You get three values out of it: the tenant id, the client id and a client secret. You also create four app roles and assign groups to them:

| App role value | CRM role |
| --- | --- |
| `CRM.Admin` | Admin |
| `CRM.Manager` | Manager |
| `CRM.Banker` | Banker |
| `CRM.Analyst` | Analyst |

Set "Assignment required?" to Yes so unassigned accounts cannot sign in, and add a Conditional Access policy that requires multi-factor authentication. Put the client secret's expiry date in the team calendar: sign-in stops the day it expires.

### The database and its backups

- The database lives at `CRM_DB_PATH` (`/var/lib/crm/workspace.db` on Linux, a Docker volume under Docker). It holds the member directory, member and loan numbers, logged mail and the audit log. The CRM does not encrypt the file, so the data disk and the backup target must be encrypted (BitLocker, LUKS or the cloud provider's disk encryption).
- Choose a backup target that is not the CRM's own disk: a file share for the nightly `npm run backup`, or Litestream to S3-compatible storage or Azure Blob. Section 8 of [self-hosting](../self-hosting.md) covers both.
- Keep `CRM_MAIL_KEY`, `ENTRA_CLIENT_SECRET`, `CRM_FINGERPRINT_SECRET` and the backup keys in the credit union's password vault, apart from the backups.

### A domain and TLS

- A DNS name staff will type, for example `crm.example.org`, and a certificate for it from the credit union's certificate authority.
- A reverse proxy (nginx or IIS with Application Request Routing) that terminates TLS and forwards to the CRM on `127.0.0.1:4410`. It must pass the `Origin` header and cookies untouched, set `X-Forwarded-For` and not cache responses. `deploy/nginx.conf.example` is a working starting point.
- Outbound https from the server to `login.microsoftonline.com` and `graph.microsoft.com`. Nothing needs to reach the server from the internet.

## 2. Install and first boot

### Settings

Copy `deploy/crm.env.example` to `/etc/crm/crm.env` (Linux) or `deploy/crm.env` (Docker) and fill it in. Restart the CRM after any change. The full list is in [deploy](../deploy.md); these are the ones an install touches.

| Variable | What it does | Example | Required |
| --- | --- | --- | --- |
| `NODE_ENV` | Production mode. | `production` | Yes |
| `CRM_AUTH_MODE` | Sign-in with Microsoft. `local` is refused in production. | `entra` | Yes |
| `CRM_PUBLIC_ORIGIN` | The https address staff type, with no trailing slash. Cookies, the sign-in redirect and the form origin check follow it. | `https://crm.example.org` | Yes |
| `ENTRA_TENANT_ID` | Directory (tenant) ID from the app registration. | a GUID | Yes |
| `ENTRA_CLIENT_ID` | Application (client) ID. | a GUID | Yes |
| `ENTRA_CLIENT_SECRET` | The client secret's Value. | from Entra | Yes |
| `CRM_MAIL_KEY` | Seals Outlook sign-in tokens. Losing it makes every banker reconnect Outlook. | output of `openssl rand -base64 32` | Yes |
| `CRM_STAFF_EMAIL_DOMAINS` | Your email domains. Mail only among these is internal and never logged. | `example.org` | Yes |
| `CRM_FINGERPRINT_SECRET` | Keys the fingerprints of tax IDs and account numbers. At least 32 characters. Changing it later breaks stored fingerprints. | a long random string | Yes in production |
| `CRM_DB_PATH` | Where the database file lives. The Docker image sets it. | `/var/lib/crm/workspace.db` | Yes for a Node install |
| `CRM_HOST`, `CRM_PORT` | Address and port the CRM listens on. | `127.0.0.1`, `4410` | No |
| `CRM_TIME_ZONE` | The credit union's clock for dates, times and "today". | `America/New_York` (default) | No |
| `LITESTREAM_BUCKET`, `LITESTREAM_ENDPOINT`, `LITESTREAM_ACCESS_KEY_ID`, `LITESTREAM_SECRET_ACCESS_KEY` | The Docker image's built-in replication to S3-compatible storage. | `crm-backups` | Docker, unless `LITESTREAM_DISABLED=1` |
| `LITESTREAM_DISABLED` | Run the Docker image on local backups instead. | `1` | No |
| `CRM_BACKUP_DIR` | Folder the nightly backup writes to. | `/mnt/crm-backups` | No |
| `CRM_MAIL_SYNC` | Logs email with known contacts every five minutes. Needs `Mail.Read` approved. | `0` until approved | No |
| `CRM_MS_CALENDAR` | Logs meetings and fills Upcoming meetings. Needs `Calendars.Read`. | `0` until approved | No |
| `CRM_MS_FILES` | OneDrive folders on deals, companies and contacts. Needs `Files.ReadWrite`. | `0` until approved | No |
| `CRM_MS_LIBRARY` | The shared SharePoint Team Library. Needs `Sites.Selected`. | `0` until approved | No |
| `CRM_MS_SEND` | Sending email, sequences and the daily digest from the CRM. Needs `Mail.Send`. | `0` until approved | No |
| `CRM_TABLEAU` and `CRM_TABLEAU_URL`, `CRM_TABLEAU_SITE`, `CRM_TABLEAU_TOKEN_NAME`, `CRM_TABLEAU_TOKEN_SECRET` | The Tableau feeds (section 5). | `1` | No |
| `CRM_APOLLO`, `CRM_APOLLO_API_KEY`, `CRM_APOLLO_MONTHLY_CAP` | Apollo company lookups (section 5). The cap defaults to 500 units a month. | `1` | No |
| `CRM_OCR` | Reads text from business card photos with Tesseract installed on the server. | `1` | No |
| `CRM_HEALTH_ALERT_COMMAND` | What the health monitor runs after three failed checks in a row. | a mail command | No |

A missing or malformed required setting stops the CRM at start with a sentence naming it (`journalctl -u crm -n 50`, or the container log).

### First boot and health check

1. Start the service (Docker: `docker compose -f deploy/docker-compose.yml up -d --build`; Linux: `sudo systemctl enable --now crm`). The Docker build runs the full test suite and fails if anything is wrong.
2. On the server, run `curl -s http://127.0.0.1:4410/healthz`. It answers 200 with `"ok":true`, whether the database answers, the migrations applied and the version. Migrations run by themselves at every start.
3. From a staff PC, open `https://crm.example.org/healthz`. It answers `{"ok":true}` with a trusted certificate.
4. Install the nightly backup and the health monitor (sections 8 and 10 of [self-hosting](../self-hosting.md)), then run one restore drill: `sh deploy/restore-drill.sh <backup file>` ends with `restore drill passed`.

### The first admin

There is no setup screen and no default password. Assign at least one person to `CRM.Admin` in Entra before the first start. The first time that person opens the CRM they are sent to Microsoft and back, and they are an admin. Everyone else gets the role Entra gives them at their first sign-in. A person with no role sees "Your account has not been given access to the CRM".

Roles are never changed inside the CRM. To change someone's role, change their Entra group; it applies at their next sign-in. A person holds one CRM role: the highest Entra gives them, and an admin can do everything a manager can.

## 3. Security settings to confirm

Walk through this list with information security before real data goes in.

| Area | What to confirm | Where |
| --- | --- | --- |
| Sign-in | Microsoft Entra only, single tenant, "Assignment required?" Yes, multi-factor authentication by Conditional Access. | Entra admin center |
| Session limits | A session ends after 10 hours, or 30 minutes with no request. These are fixed. **Disable** on a user ends their sessions at once. | Settings, **Users**, **Edit** |
| Roles | Each Entra group maps to the right app role. Check the list of people and roles. | Settings, **Users** |
| Team visibility walls | Special Assets (or any team whose work must be hidden) is a walled team. Managers above it still see it. Share and block links are deliberate. | Settings, **Teams** |
| The loan wall | Loan-keyed Tableau figures follow the loan's team: a viewer who cannot see the loan sees none of its figures, on pages or in report sums. Nothing to set; check it in the demo (section 10). | [Teams](../teams.md#tableau-facts) |
| Audit log | Every change records who, when, before and after. Refused sign-ins and sign-outs are logged too. | Settings, **Audit report** |
| CSV downloads | Which roles may download CSV. Every download is logged with its filters and row count. | Settings, **Access** |
| Record views | Who opened a company, contact, deal, loan or member page. Kept 730 days by default. | Settings, **Access** |
| Retention schedule | The credit union's periods for the audit log, activities and notes, and logged mail text. The CRM empties mail text past its period; it never deletes the audit log or activities. | Settings, **Access**, **Retention schedule** |
| Access review | Each quarter: check roles, teams and who sees into walled teams, disable anyone **Inactive over 90 days** who should not have access, then **Mark reviewed** with a note. | Settings, **Access review** |
| Sensitive numbers | Every text field refuses account, routing and Social Security numbers and dates of birth. An admin can redact older text with "Redact a field". | [Sensitive data](../sensitive-data.md) |

To see who can see what, a walled team works like this: its people see only their own team's work (and any team linked to theirs by a share), and no one outside sees its deals, loans, notes or tasks, in lists, search, totals or reports. Companies, contacts and members stay one shared directory for everyone.

![Settings, Teams with Special Assets walled and a share link to Portfolio Review](img/onboard-teams.png)

![Settings, Access review with the Mark reviewed form and each person's role, team and last sign-in](img/onboard-access-review.png)

## 4. Shape it to the group

Click **Settings** in the sidebar for the Settings index: every settings page, what it does and who may use it. Work through it roughly in this order. Each change is audited.

![The Settings index](img/onboard-settings-index.png)

| Step | What you decide | Where | Who |
| --- | --- | --- | --- |
| Teams | The team tree under All teams, which teams are walled, share and block links. Everyone starts in All teams and sees everything until you act. | Settings, **Teams** | Admins |
| Users | Each person's team and branch. Pre-register people who have not signed in yet with **Pre-register a user** (email, name, role, team), so imports can name them as owners. | Settings, **Users** | Admins |
| Branches | The branch list used on companies, memberships and staff. **Add branch**. | Settings, **Branches** | Admins |
| Products | The catalog: name, family, pipeline, what the amount means, whether it is lending. | Settings, **Products** | Managers and admins |
| Pipelines | Product pipelines (Commercial lending, SBA lending, Deposits and treasury, Cards and merchant services) and the Relationships pipeline. Rename, copy or add one; add, rename and reorder stages with **Add a stage** and **Edit**. | Settings, **Pipelines** | Managers and admins |
| Probabilities | Each stage's chance to close, on the stage's **Edit**. Chances must rise as stages advance. | Settings, **Pipelines** | Managers and admins |
| Stage rules and grace periods | **Required to enter**: fields a deal needs before it enters a stage. On **Edit**: the days a deal may sit before it is Stuck (replaces the default 21 and 30 days) and a line of guidance. | Settings, **Pipelines** | Managers and admins |
| Stage task templates | **Tasks opened on entering this stage**: tasks every deal gets on entering, with a due date in business days and an assignee. | Settings, **Pipelines** | Managers and admins |
| Field layouts | The **Fields** fold on each pipeline hides optional built-in deal fields. On a custom field, **Section on the record page** groups fields under a heading such as "SBA details". | Settings, **Pipelines** and **Custom fields** | Managers (pipelines), admins (fields) |
| Choice lists | Company types, deal roles, lost reasons, task types, call outcomes, collateral types, competing lenders and the rest. Lost reasons record the member's outcome, never a credit decision. | Settings, **Choice lists** | Admins |
| Custom fields | Extra fields on contacts, companies, deals, loans and referral sources: kind, required, filter and column flags, and for deal fields **Show in pipelines** and **Show for products**. Managers fill in values on records but do not define fields. | Settings, **Custom fields** | Admins |
| Relationship tiers | How many days a company of each tier may go without a call, meeting or email. | Settings, **Relationship tiers** | Admins |
| Loan settings | How far ahead Today warns about loans maturing with no renewal started (default 120 days). | Settings, **Loan settings** | Managers and admins |
| Concentration limits | A limit in dollars per product family, NAICS sector and collateral type; the Concentration report flags rows over or near it. Limits change over time; every change is in the audit log. | Settings, **Concentration limits** | Managers and admins |
| Templates | Shared email templates and call report templates. | Settings, **Email templates**, **Call report templates** | Managers and admins |
| Holidays | Dates sequences skip; **Add US Federal Reserve holidays for <year>**. | Settings, **Holidays** | Admins |
| Goals | Booked amount, deals won, calls, meetings, new pipeline and referrals sent, per banker or team, by month or quarter. **Edit in a grid** sets many at once. | **Goals** under Insights | Managers and admins |
| Team default views | Save a list view (filters and columns) and share it with a team, so everyone's Deals list opens the same way. The Deals list shows the Company column by default. | Any list, see the [manager guide](manager.md#share-a-saved-view-with-a-team) | Managers |

Each company's relationship review runs on a 12-month cycle: the first date comes from the earliest annual review of its open loans, and each saved review proposes the next one twelve months on. Bankers can change a date on the company's **Relationship review** card.

Details: [admin guide](admin.md), [manager guide](manager.md#4-manage-pipelines-and-stages), [configuration](../configuration.md), [deals](../deals.md#stage-rules).

## 5. Bring in the data

### The import order

An admin uploads each file on Settings, **Imports**: choose **What is in the file**, pick a CSV of up to 10 MB and click **Upload and check**. Every upload is a dry run first: every row goes through the real checks and nothing is saved. When the check is clean, click **Commit this import** and confirm. IT can run the same import from the command line with `npm run import` (see [import](../import.md)).

![Settings, Imports with the upload form and the HubSpot mappings](img/onboard-imports.png)

| Order | What | File | Notes |
| --- | --- | --- | --- |
| 1 | Users | none | People appear at their first sign-in. Pre-register owners who have not signed in yet on Settings, **Users**, so owner columns match them. |
| 2 | Mappings | none | On Settings, **Imports**, map HubSpot lost reasons, products, owners, deal contact roles, pipelines and stages to the CRM's. HubSpot's standard stages are mapped already. |
| 3 | Companies | Companies (HubSpot) | Record ID, name, domain, owner and the rest. |
| 4 | Contacts | Contacts (HubSpot) | Linked to companies by the HubSpot record ID imported in step 3. |
| 5 | Deals | Deals (HubSpot) | Linked to companies and contacts by record ID; pipeline and stage through the mappings. |
| 6 | Members | Memberships (core extract) | Member number, holder, opened date, branch code. |
| 7 | Loans | Loans (core extract) | Loan number, borrower member number or name, amounts, rate, maturity, officer. |
| 8 | History | Notes, calls and meetings (HubSpot) | Keeps the original date and owner; shows "Imported from HubSpot". |
| 9 | Tasks | Tasks (HubSpot) | Open and completed tasks, linked by record ID. |
| 10 | Prospect lists | command line only | `npm run import -- prospects "<list name>" <path> --as <owner email> --actor <admin>`. |

What to watch on each batch page:

- **Columns that will not be read.** A warning leads the page when a column is dropped or an expected one is missing. Only mapped columns are stored; columns that look like SSNs, tax IDs, account or routing numbers are dropped and named.
- **Errors.** Every problem of a row is listed at once. **Download the failed rows (CSV)**, fix them and upload again, or click **Leave out the refused rows** to commit the rest.
- **Duplicates are never merged.** A row that looks like an existing record is still created as its own record and listed under duplicates. A person merges a pair later from **Possible duplicates** on the Companies or Contacts list, with **Merge into…**.
- **Re-runs are safe.** A row already imported is skipped. A changed row is listed with old and new values; fields a person edited in the CRM since are kept.
- **Undo.** For 30 days after a commit, **Undo this import** on the batch page archives every record that import created, in one step. It refuses, naming the files, when a later import used its records; undo the later one first.
- Commit the same day: the uploaded file is deleted 24 hours after upload, and the failed-rows file and batch report after 7 days.

### Tableau feed

Tableau gives each client its official relationship manager and a few figures (balances, maturities) on the company page and in reports.

1. IT creates a read-only Tableau service account with a personal access token, sets `CRM_TABLEAU=1` and the `CRM_TABLEAU_*` settings, and restarts.
2. An admin opens Settings, **Tableau**, chooses **Add a feed**, picks a report, the key column (member number, tax ID or loan number), the manager column and the columns to keep.
3. Open the feed and click **Sync now**. Link each unmatched row to its company; the next sync fills its figures. Map Tableau manager names that match no user.
4. Matching is exact: names and emails are never used to match a client. Tax IDs and account numbers are stored only as a fingerprint and the last four digits. Columns you do not keep are never stored.

Details: [Tableau](../tableau.md), [admin guide](admin.md#8b-tableau).

### Apollo and enrichment

- IT turns Apollo on with `CRM_APOLLO=1` and `CRM_APOLLO_API_KEY`; `CRM_APOLLO_MONTHLY_CAP` limits the units a month (500 by default).
- Only managers and admins look a company up: **Look up** on the company's Business profile panel, or **Look up these companies** for up to 50 at once. Bankers see the results and can **Accept** a value into the company.
- What leaves the credit union: the company's legal name and website domain (Apollo is sent these two). A people lookup sends Apollo's own organization and person ids. No member number, tax ID, account or loan number, balance, deal or note is ever sent, and a name holding such a number is refused before anything is sent.
- Every lookup is logged with who started it and the exact values sent: Settings, **Enrichment**. Provider data is deleted after 365 days unless a banker accepted it into the company.

Details: [enrichment](../enrichment.md).

## 6. Connect mail and calendar

Each feature is off until information security approves its Microsoft permission. Settings, **Ask IT for** is one page to hand to IT with every setting and permission.

![Settings, Ask IT for](img/onboard-ask-it.png)

1. Security approves the delegated permission in Entra (`Mail.Read` for mail, `Calendars.Read` for calendar) and grants admin consent.
2. IT sets `CRM_MAIL_SYNC=1` (and `CRM_MS_CALENDAR=1`) and restarts.
3. Each banker opens their name menu, **Outlook connection**, then **Connect Outlook**, and approves the Microsoft prompt. Each banker connects their own mailbox; there is no tenant-wide mailbox access. When IT turns on another feature later, bankers click **Reconnect** once.
4. Admins check who is connected at `/admin/outlook` (**Outlook connections**): each banker, mailbox, status and last success. It never shows message content.

What is stored, and what is not:

- Stored: email between a banker and an outside address that exactly matches one contact's email, on that contact's timeline and their company and open deal; meetings with a known contact.
- Never stored: mail with no matching contact (unless the banker turns on their private Not logged list, which keeps only sender, subject and date for 14 days), drafts, invitation text, meeting links, private meetings, internal-only mail, mail the banker categorizes "CRM private", excluded addresses, and any message that mentions an account number, routing number, Social Security number or date of birth.
- The CRM never changes or deletes anything in a mailbox. Sign-in tokens are sealed with `CRM_MAIL_KEY`. A banker's connection, settings and skipped mail are visible only to that banker and admins.

Details: [getting started](getting-started.md#connecting-outlook), [mail](../mail.md), [calendar](../calendar.md).

## 7. Go-live checklist

| Item | Who |
| --- | --- |
| Hosting decision recorded with date and approver | IT and the business owner |
| Entra app registration, four app roles, groups assigned, assignment required, MFA policy | Entra administrator |
| Client secret expiry in the team calendar | IT |
| Data disk and backup target encrypted; secrets in the vault | IT |
| TLS certificate, reverse proxy, `/healthz` green from a staff PC | IT |
| Nightly backup running and alerting; one restore drill passed | IT |
| Health monitor and alerts installed | IT |
| First admin signed in | First admin |
| Teams, walls and links set; users placed in teams | Admin |
| Products, pipelines, stages, probabilities, stage rules and stage tasks | Managers |
| Choice lists, custom fields, relationship tiers | Admin |
| Concentration limits and goals set | Managers |
| Retention schedule and CSV download roles set | Admin, with compliance |
| Imports committed in order; duplicates reviewed | Admin |
| Tableau feeds syncing; unmatched rows linked | Admin |
| Mail and calendar permissions approved and switched on | Security and IT |
| Every pilot banker connected Outlook | Bankers |
| First access review marked | Admin |

# Part two: onboarding the team

## 8. Rollout plan by week

| Week | Who | What they do | What you check |
| --- | --- | --- | --- |
| 0 | Admin, two managers | Shape the CRM (section 4), import (section 5), run the demo training (section 10). | Imports committed; Settings complete. |
| 1 | Pilot: 3 to 5 bankers and their manager | Connect Outlook, start each day on **Today**, log every call, work their tasks. | Settings, **Users**: everyone has a recent last sign-in. `/admin/outlook`: every pilot banker connected. |
| 2 | Pilot | Move deals through stages, set next steps and forecast categories. Turn on the private Not logged list on **Outlook connection** and add the missing contacts it shows. | Today's **Stuck** list shrinking. **Banker activity** showing calls and emails for each pilot banker. |
| 3 | Pilot, plus one champion per team | Champions sit with the pilot, then help their own team prepare. Managers run one pipeline meeting from **Boards** and one 1:1 with **Prepare for 1:1**. | Pilot feedback collected; any missing field or choice added in Settings. |
| 4 | Everyone | All bankers connect Outlook and attend their role's training. Managers set goals for the month. | Users and Outlook connections complete; goals set. |
| 5 and 6 | Everyone | Daily use. Managers coach from Banker activity; the admin answers questions and adjusts settings. | The 30-day checks in section 11. |
| End of quarter | Admin | First quarterly **Access review**. | "Reviewed by <you>, on <date>" at the top of the page. |

Champions are the bankers who used the pilot most. Give each team one, and point new questions to them first.

## 9. First day for each role

### Banker

1. Open the CRM from Microsoft 365 or the address IT gave you. You land on **Today**. See [getting started](getting-started.md).
2. Open your name menu, **Outlook connection**, and click **Connect Outlook**.
3. Read **Today**: work **Overdue**, then **Due today**, then **Stuck** and **Closing soon** ([banker guide, section 1](banker.md#1-start-the-day-on-today)). On a phone the tiles come first, above the sections.
4. Open **Deals** (it opens on your own deals, with each deal's company) and check each deal's stage, amount and expected close. Fix what is wrong.
5. After your next call, open the deal or company and click **Log a call** ([section 2](banker.md#2-log-a-call-with-a-follow-up)). Leave **When** as it is and the call is stamped the moment you click **Log call**; change it only for a call that happened earlier. Add a follow-up under **Follow up**.
6. Star the companies and deals you work most (**☆ Star**); they show under **Starred** on Today.
7. On your iPhone, open the CRM in Safari, sign in and choose Add to Home Screen ([On your iPhone](banker.md#on-your-iphone)).

### Manager

1. Do the banker's first day, steps 1 to 3.
2. On **Today**, use **Mine | Team** to switch to the team view: Team pipeline, Team key dates and Stuck grouped by banker ([manager guide, section 1](manager.md#1-see-the-team-pipeline)).
3. Open **Boards** and walk one pipeline with your bankers.
4. Check Settings, **Pipelines**: stages, chances, **Required to enter** and stage tasks fit how your team works ([section 4](manager.md#4-manage-pipelines-and-stages)).
5. Open **Goals**, then **Edit in a grid**, and set this month's targets ([section 10](manager.md#10-set-goals-and-read-the-forecast)).
6. Set the concentration limits on Settings, **Concentration limits**, and open **Reports**, **Concentration** to see the flags.
7. Open **Reports**, **Banker activity** to see where each banker starts ([section 7](manager.md#7-coach-with-activity-reports)).

### Admin

1. Open **Settings** for the index of every settings page.
2. On Settings, **Users**, check every person's role and set their team and branch with **Edit** ([admin guide, section 1](admin.md#1-users-and-roles)).
3. On Settings, **Teams**, confirm the walls and links ([section 8](admin.md#8-teams)).
4. On Settings, **Access**, set the CSV download roles and the **Retention schedule** ([section 9](admin.md#9-audit-report-and-export-controls)).
5. On Settings, **Imports**, check the last batches and their duplicates ([section 5](admin.md#5-imports-with-a-dry-run)).
6. Open `/admin/outlook` and note who has not connected Outlook yet.
7. Open Settings, **Audit report** with **Admin actions** to see the setup changes so far.

### Analyst

1. Sign in. Your **Today** is a report desk: Data quality, your saved reports and the built-in reports ([analyst guide, section 1](analyst.md#1-find-your-way-around)).
2. Open **Data quality**'s links: open records missing a required field and possible duplicates. Pass them to the owner or an admin.
3. Open **Reports** and run Pipeline, Conversion and Maturities ([section 2](analyst.md#2-built-in-reports)).
4. Open **Reports**, **New report**, build one question the business asks often and save it ([section 3](analyst.md#3-the-report-builder)).
5. Download one report with **Download CSV** ([section 5](analyst.md#5-csv-exports)).

## 10. Training sessions, 45 minutes per role

Run each session on demo mode, so nobody touches real data. On a laptop: `npm run demo`, then open http://localhost:3000 and pick a sample user ([demo](../demo.md)). Restart the demo before each session to start clean. The [demo script](demo-script.md) has the clicks for the leadership version.

### Bankers (sign in as Priya Nair)

| Minutes | Topic |
| --- | --- |
| 0 to 5 | Why: one place for every relationship, mail logged for you, Today tells you what is next. |
| 5 to 15 | **Today**: tiles, Overdue, Due today, Stuck with its reasons, Closing soon, Key dates. |
| 15 to 25 | A deal from start to finish: open Cobalt Ridge Machining, log a call with a follow-up, move the deal a stage on **Boards**, see a stage rule ask for a field. |
| 25 to 32 | **Outlook connection**: Connect Outlook, what is logged and what is never stored; mail on a timeline. |
| 32 to 38 | Search, **New**, Starred, a business card on the phone. |
| 38 to 45 | Each banker connects their own Outlook in production, with the trainer at hand. |

### Managers (sign in as Marcus Oyelaran)

| Minutes | Topic |
| --- | --- |
| 0 to 10 | Today's team view, **Mine \| Team**, Stuck by banker, **Prepare for 1:1**. |
| 10 to 20 | **Boards** for the pipeline meeting; reassigning an owner. |
| 20 to 30 | Settings, **Pipelines**: a stage's chance, **Required to enter**, stuck days, a stage task. Settings, **Concentration limits**. |
| 30 to 40 | **Goals**, **Forecast**, **Executive summary**, **Banker activity**. |
| 40 to 45 | Walls: sign in as Priya, then Renee Calder, and see Special Assets' deals appear and disappear. |

### Admins (sign in as Dana Whitlock)

| Minutes | Topic |
| --- | --- |
| 0 to 10 | The **Settings** index; Users, Pre-register a user, Teams, walls and links. |
| 10 to 20 | Choice lists, Custom fields (add "Fiscal year end" to Companies), Products. |
| 20 to 30 | Imports: upload, dry run, warnings, duplicates, commit, Undo this import. |
| 30 to 38 | Access, Retention schedule, Audit report, Access review. |
| 38 to 45 | Tableau feeds and the Drift report; Ask IT for; Enrichment log. |

### Analysts (sign in as Lena Hofstad)

| Minutes | Topic |
| --- | --- |
| 0 to 10 | Today as a report desk; what an analyst can and cannot change. |
| 10 to 25 | Built-in reports: Pipeline, Conversion, Cycle time, Maturities, Book of business. |
| 25 to 40 | The report builder: columns, filters, grouping, "is in the period", saving and sharing; a dashboard. |
| 40 to 45 | CSV downloads and why each is logged; walls (Lena sees Special Assets through a share link). |

## 11. How to tell it is working after 30 days

| Question | Where to look | What good looks like |
| --- | --- | --- |
| Is everyone signing in? | Settings, **Users** (Last sign-in); Settings, **Access review** | Every active person signed in this week; nobody marked **Inactive over 90 days**. |
| Is mail being logged? | `/admin/outlook` | Every banker connected, status healthy, a recent last success. |
| Are bankers logging calls and meetings? | **Reports**, **Banker activity** (weekly trend, calls and meetings by type) | Every banker has activity each week. |
| Is the pipeline current? | **Today** and **Executive summary** (stuck count); **Deals** with Needs attention | Stuck deals falling; next steps set. |
| Are records complete? | **Reports**, **Missing required fields**; **Possible duplicates** on Companies and Contacts | Short lists that shrink. |
| Do figures agree with Tableau? | **Reports**, **Tableau drift** | Few deals owned by someone other than the client's manager; few loans that differ. |
| Are goals in reach? | **Goals**, **Forecast** | Targets set for the month; coverage readable. |
| Is the forecast moving honestly? | **Forecast**, **Compare with week of** | Changes since the earlier week are explained. |
| Is anything risky? | Settings, **Audit report** with **Exports only** | Downloads match what people need. |

A banker with few emails logged usually has not connected Outlook; help them connect before reading anything into the number.

## 12. Where to get help

- **Glossary.** Under **Help** in the sidebar: every term the CRM explains, such as Weighted, Commit and Stuck. A small **?** beside a figure or heading explains it in place.
- **Settings index.** Click **Settings** for every settings page, what it does and who may use it.
- **Role guides.** [Getting started](getting-started.md), [banker](banker.md), [manager](manager.md), [admin](admin.md), [analyst](analyst.md).
- **IT pages.** [Self-hosting](../self-hosting.md), [deploy](../deploy.md), [auth](../auth.md).
- **People.** Ask your team's champion first, then your manager, then an admin.
