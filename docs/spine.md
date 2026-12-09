# Workspace spine

The design for the credit union's internal business banking CRM. It replaces HubSpot as the system bankers work in and as the place the Business Banking Concept hands its conversations to. It is built for B2B sales inside a credit union: members, deals, loans and referral sources are built-in records, not custom objects.

The CRM lives in `crm/` of the Business Banking Concept repository, beside the concept app it receives conversations from, as a separate Node project with its own checks and Railway service. Its foundation (migrations, command gateway, audit log, sessions, page shell and widgets) was copied from the Finest Address workspace in brief B0, without that domain or its history.

## Goals

1. One place for every business relationship: companies, their people, membership, deals, booked loans, and who referred them.
2. Pipelines that match how the credit union lends and opens business accounts, with each contact's role in each deal.
3. Email logged automatically from each banker's Outlook mailbox, so the timeline is complete without copy and paste.
4. Reports managers trust: pipeline, conversion, referral source performance, loan maturities and banker activity.
5. Conversations from the Business Banking Concept arrive as deals with their banker room and draft memo linked.

## Owner decisions (December 9, 2026)

- A fresh codebase in `crm/` of the Business Banking Concept repository (a new repository could not be created from the build session). Only the Finest Address foundation was copied; migrations restart at `0001` because the pilot starts on a new database.
- Customers are credit union members. A member is a business or a person with a member number. A prospect becomes a member when staff record the membership; nothing else changes the record's identity.
- Staff sign in with Microsoft Entra ID (OpenID Connect, authorization code with PKCE), single tenant. Clerk and Google sign-in are removed. Multi-factor authentication is enforced by the credit union's Entra Conditional Access policy for the app.
- Outlook auto-logging uses Microsoft Graph with delegated permissions. Each banker connects their own mailbox once. There is no tenant-wide mailbox access.
- The pilot runs on fictional data on the current Railway hosting. Real member data waits for the credit union's vendor and security review and its hosting decision. No core banking or loan origination system integration in the pilot: loans and memberships are entered by staff or imported from CSV.
- Credit decisions stay in the loan origination system. The CRM records the relationship pipeline and the booked loan. Lost reasons describe the member's outcome (chose another lender, withdrew, referred elsewhere, duplicate or test, other), never a credit decision. Adverse action notices are never produced here.
- Never auto-merge records on a shared email or name. An email address on more than one contact never links automatically.

## Tech choices

Kept from the foundation:

- Node 24 and `node:sqlite` (WAL). Numbered SQL migrations in `src/db/migrations/`, tracked with `PRAGMA user_version`.
- TypeScript with native type stripping, erasable syntax only. `tsc --noEmit` in CI.
- Server-rendered HTML with plain GET and POST forms and one escaping template function. JSON only for `/api/commands`, the concept intake endpoint and a few read endpoints.
- Money in integer cents. Rates in basis points. Dates as ISO strings. IDs as UUID text. Every mutable row has a `version`. Append-only tables are enforced by triggers.
- Every write goes through the command gateway: one transaction writes the record, an audit before/after entry and an idempotency receipt. A stale `version` returns 409.
- Litestream backups, Prettier, ESLint, type check and tests in GitHub Actions.

New:

- Sign-in: Entra ID OIDC. The app checks `iss`, `aud`, `tid` (the credit union's tenant only), `exp` and `nonce`, and maps Entra app roles to CRM roles. `CRM_AUTH_MODE=local` remains for development and is refused in production.
- Mail: Microsoft Graph delta queries on Inbox and Sent Items per connected banker. Refresh tokens are sealed with AES-256-GCM under the app's master key.

## Roles

- `admin`: settings, users, pipelines, imports, all records.
- `manager`: all records, reassigns owners, sees every banker's activity reports.
- `banker`: all companies, contacts, deals and loans; owns records; connects their own mailbox.
- `analyst`: reads all records, works tasks and needs lists, cannot change owners or close deals.

In the pilot every staff role can read every relationship record. A logged email is visible to staff who can open a record it is linked to. A banker's mailbox connection, its settings and anything it skipped are visible only to that banker and admins.

## Data model

### Directory

- `companies`: legal name, DBA, entity type, NAICS industry, annual revenue (cents), employee count, website, owner (user), branch, lifecycle (`prospect`, `member`, `former_member`), first referral source.
- `contacts`: name, title, owner, notes. `contact_methods`: emails and phones, each with a kind and a primary flag. An email may be on more than one contact; such an address never auto-links.
- `company_contacts`: a contact's role at a company (`owner`, `officer`, `cfo`, `controller`, `bookkeeper`, `outside_cpa`, `outside_attorney`, `employee`, `other`), optional ownership percent in basis points, start and end dates.
- `memberships`: member number (unique), a company or a contact (exactly one), opened and closed dates, branch. A company with an open membership has lifecycle `member`.
- `branches` and `users` (Entra object id, email, name, role, branch, active).
- `import_batches` and `source_records`: every imported row keeps its source system, source ID and raw hash.

### Referral sources

- `referral_sources`: kind (`cpa`, `attorney`, `broker`, `existing_member`, `employee`, `partner_lender`, `website`, `event`, `campaign`, `other`), name, optional linked contact, company or user, owner, active.
- A deal carries one referral source and its referral date. A company keeps its first referral source. Reports attribute deals, wins and booked loan volume to sources.
- Recording a won deal with an outside referral source opens a "thank the referrer" task for the deal owner.

### Pipelines and deals

- `pipelines` and `pipeline_stages`: stages are data. Each stage has an order, a default probability, and whether it closes the deal as won or lost. Seeded:
  - Commercial lending: Lead, Discovery, Application, Underwriting, Approved, Closing, Booked (won), Lost.
  - SBA lending: Lead, Pre-qualification, Application, Underwriting, Credit approval, Closing, Funded (won), Lost.
  - Deposits and treasury: Lead, Discovery, Proposal, Onboarding, Opened (won), Lost.
- `deals`: company, pipeline, stage, owner, name, product (`term_loan`, `line_of_credit`, `commercial_real_estate`, `equipment`, `sba_7a`, `sba_504`, `deposits`, `treasury_management`, `other`), requested amount (cents), expected close date, referral source, lost reason, origin (`manual`, `concept`, `import`) and, for concept deals, the concept case ID (unique).
- `deal_contacts`: a contact's role in a deal (`decision_maker`, `borrower_signer`, `guarantor`, `financial_contact`, `outside_cpa`, `outside_attorney`, `referrer`, `influencer`, `other`), with one primary contact per deal. A contact can hold several roles on one deal.
- `deal_stage_events`: append-only, one row per stage change, for velocity and conversion reports.

### Loans

- `loans`: borrower company, originating deal (optional), loan number from the loan system, product, original amount, current balance, rate (basis points), fixed or variable, index and margin, origination and maturity dates, payment frequency, collateral description, SBA guaranty percent, status (`pending`, `booked`, `paid_off`, `charged_off`), officer, next annual review date.
- `loan_guarantors`: a contact or company guaranteeing a loan.
- Booking a loan from a won deal copies the deal's company, product and amount.
- Key dates (maturities, annual reviews, membership anniversaries) are a computed view, not a table.

### Activity

- `activities`: one timeline. Kind (`email`, `call`, `meeting`, `note`), time, subject, body, direction for email and calls, call outcome, logged by. `activity_links` ties an activity to companies, contacts, deals and loans.
- `tasks`: owner, due date, type (`call`, `email`, `follow_up`, `document_request`, `annual_review`, `referral_thanks`, `other`), priority, status, and links to a company, contact, deal or loan.

### Mail

- `mail_connections`: one per connected banker: mailbox address, sealed refresh token, delta links per folder, last success, last error, paused.
- `mail_messages`: append-only, keyed by Graph `internetMessageId` so the same message seen in two bankers' mailboxes is stored once. Sender, recipients, sent time, subject and plain-text body (clipped). Attachments stay in Outlook.
- `mail_links`: what a message is about, and how the link was made (`participant`, `manual`).
- `mail_exclusions`: per banker, addresses and domains never logged.

### Cross-cutting

`audit_log`, `receipts`, `notes`, `saved_reports`.

### Not in the spine

Calendar sync and meeting booking, sequences and bulk email, custom fields, document storage and needs lists, deposit account records, AI assistant, MCP agent connector, and core or loan origination system integration. Each returns only through its own brief.

## Outlook auto-logging rules

- Scopes: `openid`, `profile`, `offline_access`, `User.Read`, `Mail.Read`. No send permission in the pilot.
- After connecting, the first sync looks back 30 days. Later syncs use Graph delta links every five minutes and on demand.
- A message is stored only when an outside address (not the credit union's domains) exactly matches the email of exactly one contact. It links to that contact, the companies the contact currently works at, and their open deals. Unmatched mail is never stored.
- Skipped, unstored: messages in the banker's exclusions, messages with the Outlook category `CRM private`, calendar invitations, and messages whose subject or body carries account numbers, routing numbers, Social Security numbers or dates of birth (the foundation's bank-detail check).
- Staff can unlink a message from a record or hide it from timelines; hiding is audited and keeps the stored copy for retention.
- A revoked or expired connection pauses sync and shows the banker a reconnect prompt; nothing is retried with old tokens.

## Business Banking Concept intake

The concept stops writing to HubSpot and posts each consented, non-sample conversation to `POST /api/intake/concept`, signed with an HMAC shared secret.

- Idempotent per case ID and content hash. Repeated posts update the same deal and its one maintained note.
- Contact: matched only when the email is on exactly one contact; otherwise a new contact. Company: the contact's only current company, otherwise a new prospect company from the stated business name.
- Deal: the SBA pipeline for the SBA track, otherwise the pipeline that fits the stated purpose. Referral source: "Business Banking Concept website". The concept's stage moves the deal only while it is still in an intake stage, so a banker's stage is never overwritten.
- The note carries the summary, transcript excerpt, and links to the banker room and draft memo, which still require banker sign-in on the concept.
- The concept's dead outcome sets Lost with its reason. Its closed outcome is recorded on the note only; a banker chooses the won stage.

## HubSpot parity

| HubSpot | Here |
| --- | --- |
| Contacts, companies, deals, associations | Built in, plus memberships, loans and referral sources as first-class records |
| Association labels | Contact roles at a company and in a deal |
| Pipelines and stages | Data-driven, with probabilities and won/lost stages |
| Inbox connect auto-logging | Per-banker Outlook connection, matching on exact contact email |
| Tasks and queues | Tasks linked to any record, Today queue per banker |
| Reports and dashboards | Built-in banking reports, saved reports and CSV export |
| Import and export | CSV import with source records and dry run; CSV export |
| Teams and permissions | Entra app roles and branches |
| Record history | Every write audited with before and after |

Beyond HubSpot for a credit union: membership and booked loans on the record, loan maturities and annual reviews as key dates, referral source attribution to booked volume, refusal to log email carrying account or identity numbers, and concept conversations arriving with their banker room.

## Slices

Each slice is one pull request within the diff budget. B0's diff is almost all deletions, which do not count toward the budget. The acceptance test is something the owner can do by hand.

| Slice | Scope | Size | Owner acceptance test |
| --- | --- | --- | --- |
| B0 Fresh foundation | Copy the foundation without the real-estate domain; new `0001_core` migration (audit log, receipts, users, sessions, branches); new nav and empty Today | ~400 added | `npm run verify` is green; local sign-in shows the empty CRM shell |
| B1 Entra ID sign-in | OIDC with PKCE, tenant and role checks, sessions, sign-out | ~450 | Sign in with a test-tenant account; an account from another tenant is refused |
| B2 Companies, contacts, memberships | Tables, commands, list and record pages, search | ~600 | Add a company, two contacts with roles, record a membership and see it turn into a member |
| B3 Pipelines and deals | Seeded pipelines, stage editor, deals, contact roles, board view, stage events | ~600 | Move a deal across the board; its guarantor and CPA show on the deal |
| B4 Referral sources | Sources, attribution on deals and companies, thank-you task | ~350 | A CPA-referred deal is won and a thank-you task appears |
| B5 Activities and tasks | Timeline, log call, meeting and note, tasks, Today queue | ~550 | Log a call on a deal; it shows on the deal, company and contact |
| B6 Loans and key dates | Loans, guarantors, book from a won deal, key dates view | ~500 | Book a loan from a won deal; its maturity appears in key dates |
| B7a Outlook connection | Graph delegated sign-in, sealed tokens, connection page, disconnect | ~400 | A banker connects and disconnects a test mailbox |
| B7b Outlook auto-logging | Delta sync, matching, skips, exclusions, unlink and hide | ~550 | Mail with a known contact appears on their timeline; mail with an account number does not |
| B8 Concept intake | Signed intake endpoint here; a concept PR swaps its HubSpot sync for it | ~450 + ~200 | A demo-free test conversation in the concept appears as a deal with its room link |
| B9 Built-in reports | Pipeline, conversion and cycle time, referral performance, maturities, banker activity | ~550 | Pipeline totals match the board; referral report matches a hand count |
| B10 Saved reports and export | Report builder over allowed fields, saved and shared reports, CSV export | ~600 | Save a "SBA deals by referral source" report and download it |
| B11 CSV import | Companies, contacts, memberships, deals and loans from a HubSpot export and a core extract, dry run first | ~500 | A HubSpot export loads with duplicates listed, not merged |

B2 to B6 run in order. B7a can start after B1. B8 needs B3 and B4. B9 needs B3 to B6.
