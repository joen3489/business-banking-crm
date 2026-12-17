# Workspace spine

The design for the credit union's internal business banking CRM. It replaces HubSpot as the system bankers work in and as the place the Business Banking Concept hands its conversations to. It is built for B2B sales inside a credit union: members, deals, loans and referral sources are built-in records, not custom objects.

The CRM has its own repository (business-banking-crm), separate from the Business Banking Concept app it receives conversations from, with its own checks and Railway service. Its history up to the move was carried over from the `crm/` folder of the concept repository. Its foundation (migrations, command gateway, audit log, sessions, page shell and widgets) was copied from the Finest Address workspace in brief B0, without that domain or its history.

## Goals

1. One place for every business relationship: companies, their people, membership, deals, booked loans, and who referred them.
2. Pipelines that match how the credit union lends and opens business accounts, with each contact's role in each deal.
3. Email logged automatically from each banker's Outlook mailbox, so the timeline is complete without copy and paste.
4. Reports managers trust: pipeline, conversion, referral source performance, loan maturities and banker activity.
5. Conversations from the Business Banking Concept arrive as deals with their banker room and draft memo linked.

## Owner decisions (December 9, 2026)

- A fresh codebase, first built in `crm/` of the Business Banking Concept repository and since moved, with its history, to its own repository. Only the Finest Address foundation was copied; migrations restart at `0001` because the pilot starts on a new database.
- Customers are credit union members. A member is a business or a person with a member number. A prospect becomes a member when staff record the membership; nothing else changes the record's identity.
- Staff sign in with Microsoft Entra ID (OpenID Connect, authorization code with PKCE), single tenant. Clerk and Google sign-in are removed. Multi-factor authentication is enforced by the credit union's Entra Conditional Access policy for the app.
- Outlook auto-logging uses Microsoft Graph with delegated permissions. Each banker connects their own mailbox once. There is no tenant-wide mailbox access.
- The pilot runs on fictional data on the current Railway hosting. Real member data waits for the credit union's vendor and security review and its hosting decision. No core banking or loan origination system integration in the pilot: loans and memberships are entered by staff or imported from CSV.
- Credit decisions stay in the loan origination system. The CRM records the relationship pipeline and the booked loan. Lost reasons describe the member's outcome (chose another lender, withdrew, referred elsewhere, duplicate or test, other), never a credit decision. Adverse action notices are never produced here.
- Never auto-merge records on a shared email or name. An email address on more than one contact never links automatically.
- Teams (December 10, 2026): most information is open to everyone who uses the CRM by default. Walls are the exception: they keep work with unrelated entities apart and control who may change it. A client can sit inside two walls, so companies and contacts stay one shared directory. When another team, walled or not, has open work on a company, the CRM names the team and the person to talk to (never amounts or deal names), so bankers check before pitching and avoid friction. The CRM always gives the next step.

## Owner decisions (December 11, 2026)

- Tableau integration serves both Tableau Server and Tableau Cloud through the same REST API. Client keys are member number, tax ID or EIN, and account or loan number; tax IDs and account numbers are kept only as a fingerprint and last four.
- Tableau wins on the relationship manager: the book-of-business manager becomes the company's owner on every sync, refreshed each time. Deal owners are never changed; a drift report shows where they differ.

- Business enrichment (the owner asked whether Apollo, RelPro and Vertical IQ, which the credit union subscribes to, can add context for prospects, market information before meetings and insights): only managers and admins start a lookup, for one company or in bulk; bankers see what has been looked up. A lookup by a manager or admin creates contacts for the people Apollo finds at the company, with no banker confirming each one (rules in the E2 brief). There is no AI: insights are fixed rules and each shows why it fired, and vendor text is shown as the vendor wrote it. Only a company's name, website domain, city, state and NAICS code leave the credit union (see `docs/sensitive-data.md`); provider keys are environment variables only; each provider has a retention period after which its data is deleted, except a value a banker accepted into the company record. Built so far: company facts, the Business profile panel, caps and the lookup log (`docs/enrichment.md`), and the meeting prep sheet with rule-based talking points and Vertical IQ industry content (E3, `docs/insights.md`). Apollo people and bulk lookups (E2) are built: people become contacts marked "Found by Apollo, not yet met", a bulk run covers up to 50 companies, and the run is stopped by caps and rate limits (`docs/enrichment.md`). Still to build: the RelPro adapter and executives once the vendor's documentation arrives (E4).
- Sequences and Apollo contacts (owner, December 11, 2026): no automatic emails unless the credit union has a business purpose. A contact Apollo found cannot be enrolled in a sequence until a banker has marked them as met or recorded a business purpose for contacting them; one-to-one email is not blocked (`docs/sequences.md`).

## Design review (December 9, 2026)

An advisor review before B2 changed the model: the whole schema lands at once (migrations `0003` to `0009`, slice S1) because migrations must apply in sequence; links are typed nullable foreign keys with an exactly-one check, not record type and ID; there is one timeline (`activities`), so logged email and the concept's note are activities; deal history is the append-only `deal_events`; vocabularies are checked in zod (`src/domain/vocab.ts`), not SQL; lifecycle is stored but written only by membership commands. The tables below are summaries; the migrations are the source of truth.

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

- `admin`: settings, users, teams, pipelines, imports; sees every team's work.
- `manager`: sees the work of their own team and every team below it, even a walled one; reassigns owners and sees banker activity reports for that line. In other visible teams a manager acts as a banker.
- `banker`: owns records and works every deal, loan, task and note their team can see; connects their own mailbox.
- `analyst`: sees what a banker sees, works tasks and needs lists, cannot change owners or close deals.

Teams decide whose work a person sees (`docs/teams.md`). Everyone starts in the open top team "All teams" and sees all work; an admin places people in teams and can wall a team off. Companies, contacts, memberships, referral sources and vendors stay one shared directory for every role. A banker's mailbox connection, its settings and anything it skipped are visible only to that banker and admins, in every team. A logged email is visible to staff who can open a record it is linked to and whose team can see it, and to the banker whose own mailbox holds it.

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
  - Relationships (`kind = 'relationship'`): Target, Contacted, Discovery, Proposing, Banking with us (won), Not now (lost). A relationship deal has no product; it carries an estimated relationship size.
- `deals`: company, pipeline, stage, owner, name, product (`term_loan`, `line_of_credit`, `commercial_real_estate`, `equipment`, `sba_7a`, `sba_504`, `deposits`, `treasury_management`, `other`), requested amount (cents), expected close date, referral source, lost reason, origin (`manual`, `concept`, `import`) and, for concept deals, the concept case ID (unique).
- Relationships: a company can hold several open relationship deals, each named, and a person can be a deal contact on any number of them. A product deal added from a relationship stores it (`deals.relationship_deal_id`). Deal lists, My pipeline and Today count product deals by default. On a relationship board a product deal counts on its stored relationship, or with none on the company's oldest open relationship in the column, so a column never counts it twice. Merging companies keeps every relationship open.
- Relationship coverage: a company's tier (`companies.tier`) with an admin-set contact cadence per tier (`relationship_tier_cadences`) drives "Relationships due for a touch"; a relationship team (`company_team`) names who serves the company and grants no sight; product holdings come from Tableau columns mapped to product families (`holding_columns`) and booked loans.
- `deal_contacts`: a contact's role in a deal (`decision_maker`, `borrower_signer`, `guarantor`, `financial_contact`, `outside_cpa`, `outside_attorney`, `referrer`, `influencer`, `other`), with one primary contact per deal. A contact can hold several roles on one deal.
- `deal_events`: append-only: created, stage, owner, amount and reopened changes, each with a snapshot of status, amount and owner, the actor and whether a person made it. It feeds velocity, conversion, owner and amount history reports. Deals also carry status (open, won, lost), current and closed amounts, closed date, the date they entered their stage, and probability. A deal sits on a stage of its own pipeline (composite foreign key); owner may be empty (Unassigned).

### Loans

- `loans`: borrower company, originating deal (optional), loan number from the loan system, product, original amount, current balance, rate (basis points), fixed or variable, index and margin, origination and maturity dates, payment frequency, collateral description, SBA guaranty percent, status (`pending`, `booked`, `paid_off`, `charged_off`), officer, next annual review date.
- `loan_guarantors`: a contact or company guaranteeing a loan.
- Booking a loan from a won deal copies the deal's company, product and amount.
- Key dates (maturities, annual reviews, membership anniversaries) are a computed view, not a table.

### Activity

- `activities`: one timeline. Kind (`email`, `call`, `meeting`, `note`), time, subject, body, direction, call outcome, origin (`manual`, `outlook`, `concept`, `import`), hidden by whom and why. A logged email is one activity per stored message; the concept's maintained note is one activity per deal. `activity_links` ties an activity to exactly one company, contact, deal or loan per row, with how the link was made.
- `tasks`: owner, due date, type, priority, status, and nullable company, contact, deal and loan columns. A system-opened task carries a `system_key` so it opens once.

### Mail

- `mail_connections`: one per connected banker: mailbox, Entra object id, status, last success and error, next attempt (for throttling) and a sync lease. The sealed refresh token is in `mail_tokens` and delta links in `mail_cursors`, both written outside command outcomes so no secret reaches the audit log.
- `mail_messages`: append-only, unique on `internetMessageId` when present, so a message seen in two mailboxes is stored once; `mail_recipients`; `mail_sightings` records each mailbox and folder it was seen in. Attachments stay in Outlook.
- `mail_exclusions`: per banker, addresses and domains never logged. `mail_skip_counts`: what sync left out, as counts by reason and day only.

### Cross-cutting

`audit_log`, `receipts`, `saved_reports`.

### Not in the spine

Calendar sync and meeting booking, sequences and bulk email, custom fields, document storage and needs lists, deposit account records, AI assistant, MCP agent connector, and core or loan origination system integration. Each returns only through its own brief.

## Outlook auto-logging rules

- Scopes: `openid`, `profile`, `offline_access`, `User.Read`, `Mail.Read`, in a consent flow separate from sign-in with its own state and PKCE. The connected account's `oid` must equal the signed-in user's. No send permission in the pilot.
- Refresh tokens are sealed with AES-256-GCM (random 12-byte IV, the user and connection ids as additional data, a `v1:` key-version prefix) under a 32-byte master key checked at startup. Each refresh stores the rotated token; `invalid_grant` pauses the connection.
- After connecting, the first sync looks back 30 days. Later syncs use Graph delta links every five minutes and on demand.
- A message is stored only when an outside address (not the credit union's domains) exactly matches the email of exactly one contact. It links to that contact and the companies the contact currently works at, and to a deal only when the contact is on exactly one open deal. Unmatched mail is never stored.
- Skipped, unstored: drafts, messages in the banker's exclusions, messages with the Outlook category `CRM private`, calendar invitations, and messages whose subject or body carries account or routing numbers, Social Security numbers, or a date of birth named as such ("DOB", "born"). The check lives in `src/domain/sensitive.ts`. Skips are kept as counts by reason and day only.
- A message given the `CRM private` category after it was logged arrives as a delta update and hides its activity.
- Delta queries run per folder with `$select` and plain-text bodies; next links are followed and the delta link is saved in the same transaction as the page. Removed items never delete stored mail. A 410 drops the link and resyncs the last 30 days, deduplicated by message id. 429 and 503 honour `Retry-After` through `next_attempt_at`. One runner holds a lease per connection.
- Mail moved out of Inbox by a rule before the next sync is not seen.
- Staff can unlink a message from a record or hide it from timelines; hiding is audited and keeps the stored copy for retention.
- A revoked or expired connection pauses sync and shows the banker a reconnect prompt; nothing is retried with old tokens.

## Business Banking Concept intake

The concept stops writing to HubSpot and posts each consented, non-sample conversation to `POST /api/intake/concept`.

- Signed: `X-Concept-Timestamp` (unix seconds) and `X-Concept-Signature: v1=<hex HMAC-SHA256(secret, "v1:" + timestamp + ":" + raw body)>`, checked over the raw bytes in constant time, within 300 seconds. A current and a previous secret are accepted for rotation, each at least 32 bytes. The route is public, exempt from the Origin and CSRF checks, with its own 256 KB body limit and a strict schema (`schemaVersion: 1`) carrying plain text.
- One `concept.intake` command runs as `system:concept`, keyed by case id, `updatedAt` and content hash. An `updatedAt` older than the deal's `concept_updated_at` is a no-op. `deals.concept_case_id` is unique.
- Contact: matched only when the email is on exactly one contact; otherwise a new contact. Company: the contact's only current company, otherwise a new prospect company from the stated business name.
- Pipeline, chosen once at creation and never changed: SBA for the SBA track, Commercial lending for other financing, otherwise Deposits and treasury. Referral source: "Business Banking Concept website". The deal arrives unowned.
- Stage: the concept's stage moves the deal only while it sits on a stage with a `concept_key` (`new` on Lead, `meeting_booked` on Discovery or Pre-qualification) and no person has moved it.
- The maintained note is one activity per deal with the summary, transcript excerpt and links to the banker room and draft memo (https on the configured concept origin; banker sign-in still required there).
- The concept's dead outcome sends an enumerated reason. While the deal is still on a concept stage it becomes Lost with that reason; otherwise the note is updated and the owner gets a task. Its closed outcome is recorded on the note only; a banker chooses the won stage.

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
| Teams and permissions | Entra app roles for what a person may do; a team tree in the CRM for whose work they see, with walls, share and block links and managers seeing down their line (`docs/teams.md`) |
| Record history | Every write audited with before and after |

Beyond HubSpot for a credit union: membership and booked loans on the record, loan maturities and annual reviews as key dates, referral source attribution to booked volume, refusal to log email carrying account or identity numbers, and concept conversations arriving with their banker room.

## Slices

Each slice is one pull request within the diff budget. B0's diff is almost all deletions, which do not count toward the budget. S1 is the whole schema plus empty, pre-wired module files (one command registry and one route file per module, record-page panels and Today sections in `src/http/pages/panels.ts`, one stylesheet per area), so slices running in parallel never edit the same lines. Slices add no migrations; a slice that needs a schema change stops and reports it. The acceptance test is something the owner can do by hand.

| Slice | Scope | Owner acceptance test |
| --- | --- | --- |
| B0 Fresh foundation | Foundation without the real-estate domain; `0001_core`; nav and empty Today | `npm run verify` is green; local sign-in shows the empty CRM shell |
| B1 Entra ID sign-in | OIDC with PKCE, token checks, role mapping, sessions, users and branches pages | Sign in with a test-tenant account; an account from another tenant is refused |
| S1 Schema | Migrations `0003` to `0009`, vocabularies, pre-wired module files | Migrations apply; constraint tests pass |
| B2a Companies and contacts | Companies, contacts, emails and phones, roles at companies; list and record pages | Add a company and two contacts with roles |
| B2b Members and search | Memberships and lifecycle, Members list, global search, duplicate listing | Record a membership and see the company become a member |
| B3a Pipelines and deals | Stage editor, deal create, edit, move, win and lose with events | Move a deal to Booked; its history shows each stage |
| B3b Boards and deal contacts | Board per pipeline, contact roles on deals | A deal's guarantor and CPA show on the deal and on their contact pages |
| B4 Referral sources | Sources, attribution on deals and companies, thank-you task | A CPA-referred deal is won and a thank-you task appears |
| B5a Timeline | Log calls, meetings and notes; timeline panels; hide | Log a call on a deal; it shows on the deal, company and contact |
| B5b Tasks and Today | Tasks, queues, Today sections | An overdue task shows on Today and in the badge |
| B6 Loans and key dates | Loans, guarantors, book from a won deal, key dates | Book a loan from a won deal; its maturity appears in key dates |
| B7a Outlook connection | Graph consent, sealed tokens, connection page | A banker connects and disconnects a test mailbox |
| B7b Outlook auto-logging | Delta sync, matching, skips, exclusions, hide | Mail with a known contact appears on their timeline; mail with an account number does not |
| B8 Concept intake | Signed intake endpoint; a concept change swaps its HubSpot sync for it | A test conversation appears as a deal with its room link |
| B9 Built-in reports | Pipeline, conversion and cycle time, referral performance, maturities, banker activity | Pipeline totals match the board |
| B10 Saved reports and export | Report builder over allowed fields, saved and shared reports, CSV export | Save "SBA deals by referral source" and download it |
| B11 CSV import | Companies, contacts, memberships, deals and loans, dry run first | A HubSpot export loads with duplicates listed, not merged |

Order: B1 and B2a in parallel; then B2b, B3a, B5a and B6 (loans without booking); then B3b, B4, B5b and B6's booking from a won deal; B7a after B1 and B7b after B5a; B8 after B3a, B4 and B5a; B9 to B11 last.

Every slice above has landed, plus two fix slices from advisor reviews: B7c (Outlook sync) and B12 (intake and import).

## Phase 2: the spine of the B2B sales organization (owner goals, December 10, 2026)

The commercial business group is the credit union's first B2B sales organization. This CRM replaces a Salesforce or HubSpot purchase: built in house, run on the credit union's own servers, maintained as code. Its running cost is the code base and the servers.

Principles:
- Works every time. A real team depends on it daily, so consistency beats cleverness: every change is tested, audited and reversible, and the same input always gives the same result.
- Deterministic code. No AI in the request path, sync, sequences or reports. Nothing needs a model to run day to day.
- Configurable without code. Admins change fields, choice lists, pipelines and stages, deal roles, document checklists, email templates and sequences from admin pages. Routine changes never need a developer or a coding agent. Removing a field or choice archives it; data is never deleted by a configuration change. Every configuration change is a command with an audit entry.
- Self-hosted. One Node process with SQLite and a backup target the credit union controls. Most likely an internal VM; the setup kit settles the target. No third-party SaaS in the data path apart from Microsoft 365.
- Microsoft sign-in only. Staff use their existing Entra ID (Azure AD) account; nobody gets a separate password. A signed-in Microsoft session goes straight through without a sign-in page.
- Files stay in OneDrive. The CRM stores no documents, only links and file details (name, size, owner, modified date). Bankers keep using the storage the credit union already approved.
- Demo-able without Microsoft. Every Microsoft feature sits behind a provider with two implementations: Graph, and a demo provider with built-in test data. Demo mode runs the whole product (sign-in as a sample banker, mail logging, calendar, OneDrive links, sending, sequences) with no tenant, no permissions and no network. Demo mode is refused in production and shows a "Demo: test data" banner on every page.
- One model for people: every human is a contact. Businesses are companies related to contacts. Deals belong to a company and carry contacts in roles such as borrower, guarantor, broker, CPA or attorney.

| Slice | Scope | Acceptance |
| --- | --- | --- |
| P0 Demo mode | `CRM_DEMO=1`: sign in by picking a sample banker; demo Microsoft provider for mail, calendar, OneDrive and sending; `npm run demo` builds a fresh database of fictional companies, contacts, deals, loans, mail and meetings and starts the server; refused when `NODE_ENV=production` | From a clean checkout, `npm run demo` shows a full pipeline, timelines with logged mail, and every Phase 2 feature as it lands, with no Microsoft setup |
| P1 Seamless sign-in | Skip the sign-in page: redirect straight to Entra; silent sign-in when a Microsoft session exists; app roles assigned from Entra groups | A staff member opening the CRM from the Microsoft 365 app launcher lands on Today without clicking |
| P2 Admin configuration | Admin pages for choice lists (contact and company types, deal types, deal roles, lost reasons, referral kinds), pipelines and stages (add, rename, reorder, archive) and document checklists per deal type; archived values stay on old records | An admin adds the deal role "Broker" and a "Vendor" company type without a code change |
| P3 Custom fields | Admins add, rename, reorder and archive fields (text, number, money, date, choice, yes/no, user) on contacts, companies, deals and loans; shown on record pages, editable, filterable, in the report builder and CSV import | Add "Broker license state" to contacts, fill it, report on it, archive it, and the old values remain in history |
| P4 Prospecting | Prospect lists with owner, status and next follow-up date; "not contacted in N days" filters; vendor relationships on companies | A banker filters "brokers I haven't contacted in 30 days" and works the list |
| P5 OneDrive files | A Files panel on every deal, company and contact, backed by a linked folder in the owner's OneDrive, plus a Library page for the team's shared SharePoint library. "Link a folder" picks an existing folder; "Create deal folder" makes one with admin-defined subfolders (Financials, Tax returns, Legal, Collateral). The panel lists the folder live through Graph with the viewer's own Microsoft permissions: name, type, size, modified by and when, subfolders to browse, Open in Word, Excel or the browser, Download, Upload into the folder (streamed straight to OneDrive, never written to CRM disk) and a recent-changes strip. Checklist items tick when a matching file lands in their subfolder or a banker assigns a file to the item. "Share with borrower" sends a named-people link; "Insert link" adds a file link to CRM email. The CRM keeps only the folder reference and file details for the timeline (file added, file changed), never file contents | A banker creates the deal folder, the borrower's P&L lands in Financials, the checklist ticks, the file opens in Excel from the deal page, and a banker without OneDrive access to that folder sees "No access in OneDrive" rather than the files |
| P6 Calendar | Graph calendar sync per banker (Calendars.Read): meetings with known contacts become meeting activities on the timeline; upcoming meetings on Today; later, create invites from a record (Calendars.ReadWrite) | A Teams meeting with a borrower appears on their timeline and on Today |
| P7 Email from the CRM | Send an email from a record through the banker's own mailbox (Mail.Send), logged automatically; admin-managed templates with merge fields | Send a templated follow-up from a deal and see it on the timeline |
| P8 Sequences | Admin- or banker-built multi-step sequences (send now, follow up after N business days) enrolled in one click for one or many contacts; stop automatically on reply, bounce or meeting booked; daily send limits; every send from the banker's own mailbox | Enroll five brokers; the second email goes only to those who did not reply |
| P9 Self-hosting kit | Hosting checklist for IT that settles the target (internal Linux or Windows VM expected); install guide; nightly backups with a restore drill; health check and log shipping | IT stands up the CRM on an internal VM from the guide alone |
| P10 Redesign | Two-column record layout, key-facts strip, Today as a work queue, quick log with follow-up, underwriting hand-off checklist, meeting-prep strip, tablet layout | Bankers log a call and set the follow-up in one step |

Landed (December 10, 2026): P0 demo mode, P1 seamless sign-in, P2 choice lists and pipelines, P3 custom fields, P4 prospecting lists, P5 OneDrive files (deal and record folders), P6 calendar sync, P7 email from the CRM with templates, P8 sequences, P9 self-hosting kit, and the review's record-page, picker, quick-log and polish slices. The rollout plan is in [implementation-plan](implementation-plan.md).

Settled with the owner (December 10, 2026):
- Documents live in OneDrive; the CRM keeps links only. The rule against storing mail with account or Social Security numbers is unchanged.
- Microsoft integrations are built against Graph now; permissions are requested in parallel. Demo mode covers showing the product before they are granted.
- Two kinds of file location. Deal folders live in the owning banker's own OneDrive, so bankers see and manage them in OneDrive as well as in the CRM; when a banker leaves, the existing OneDrive retention keeps the folder. Team material (marketing, collateral, templates, policy) lives in a shared SharePoint or Teams library, shown on a Library page and attachable to records, so it does not depend on any one person's permissions. Deals still on the internal network drive can record the folder path for reference; the CRM does not read network drives.
- When a deal changes owner, the CRM offers to share the deal folder with the new owner while the old owner is still active.
- Custom fields and choice lists are admin-managed. New record types are out of scope for now.

Open questions:
- Information security approval for Files.ReadWrite (browse, upload, sharing links), Sites.Selected for the shared team library (or if deal folders move to SharePoint), Calendars.Read and Mail.Send.
- Hosting target, expected to be an internal VM; P9's checklist settles it.

## Next briefs

Collected from the slices' `NEEDS BRIEF` lines, roughly in priority order:

Wave 3 landed (December 10, 2026): Team Library, share links, file timeline entries and folder hand-off; sequence holidays, bounces and out-of-office replies; custom fields on new-record forms, list filters and columns, and the missing-fields report; vendors; prospecting restore, company-only entries and Today counts; header search and mail staff controls; record gaps (first referral source, Activities list, contact role edits, stage unarchive, branch archive); report builder polish and branch-wide activity report; dark mode, `/healthz` and its monitor, the Litestream Azure sidecar; import of changed rows, lost reasons, products, owners and all deal contacts.

Wave 4 landed (December 10, 2026): the team library behind `CRM_MS_LIBRARY` (Sites.Selected) with a site picker, folder sharing with a new owner, and share links for company and contact folders; loans that can wait for a borrower and custom loan fields on booking; custom fields on referral sources and custom CSV columns; vendor contact picker, review tasks, scorecards and CSV; report vocabularies, a "Me" filter, user lookup past 200 users and membership pages; import of changed owners, stages, contact methods and links, association labels, referral sources and prospect lists; a manual bounce clear, unlink cascade and theme per account; the fixes from the wave 3 review (bounce and out-of-office matching, lost-reason text, re-linking, trusted Microsoft addresses); and eight end-to-end browser journeys (`npm run e2e`).


Teams landed (December 10, 2026): an admin-managed team tree (Settings, Teams) with walled teams, share and block links between teams, and managers who see down their own line even through a wall; every list, page, CSV, count, report, search, timeline, file panel, sequence and command follows it, while companies, contacts and referral sources stay one shared directory. New users start in the open top team. Three guards keep it whole: a crawl of every route as each role, every command aimed at hidden work, and a static scan. Demo mode seeds a walled Special Assets team to show it. Do not wall a real team off without re-running those guards on the release being deployed.

Wave 5 landed (December 10, 2026), from the buyer, banker and manager reviews: loan terms on deals (rate, term, amortization, purpose, collateral, property address) and a next step with its date, with rate and collateral carried to the booked loan; search that finds records by name, saved list defaults, a confirmation page before Win or Lose, and Undo on a finished task; a manager team view and a deal report builder; a screen that refuses account, routing and Social Security numbers in every free-text field, with admin redaction of a stored field that also clears it from the audit history; a one-page new relationship form (company, people and deal together), call contacts and task check-offs on deal logs, warnings when another banker or a hidden team already works a prospect, and sharing a deal folder file with a borrower from compose; goals per banker and a forecast by category with weekly snapshots; an audit report with field-level before and after, and settings for who may download CSV, with every CSV download logged; and a handover tool for a departing banker, with tasks that follow their deal, a confirmation before handing work out of sight, and pickers and menus that only show what the viewer may use.

Wave 5 follow-ups, from its NEEDS BRIEF lines:

- Loans: the loans table has no term, amortization or purpose; decide whether a loan officer change needs a confirmation (a loan's team comes from its deal, so it never leaves sight).
- Custom fields: the missing-fields report and custom import columns ignore product-limited fields.
- Search: recently viewed records in the header list; full-text search (FTS5).
- Redaction: prospect entries, calendar events, sequence steps, templates, vendors and referral sources; text copied elsewhere before redaction; a rescan report of existing records; redact forms on more pages.
- Mail and sharing: Bcc, a Cc name field, long compose text kept on a share reload; a setting for external library sharing.
- Deals and tasks: bulk close; a done-date filter on tasks; deals-created and won links on the activity report.
- Goals and forecast: product goals on the forecast and Today, weekly goal periods, goals on loans and deposits, forecast filters, a snapshot page and pruning; configurable attention thresholds on the team view.
- Audit: an analyst sidebar link to the audit report; decide whether managers may open it and whether analysts should see deletes.
- Review follow-ups: the audit report's command and record-type filters list names used only by walled teams; tasks, companies and referral sources in a handover have no managed-line rule; a stale goal save without a version reads as "version required" rather than a conflict; decide whether `source_records.raw_sha256` (a fingerprint of the original imported row) may stay after a redaction; prospect-import payloads have no redactable fields today.
- Teams: owner filters on list pages still list every user; tasks on another owner's deal or loan stay with the leaving banker in a handover unless the receiver can see that team; a handover to someone out of sight is refused rather than confirmed.

Phase 2 follow-ups, from wave 4's NEEDS BRIEF lines:

- Microsoft: confirm in a live tenant that Graph delta returns `internetMessageHeaders`, and that site search works under Sites.Selected; a delegated or application path for a manager to share a folder only the old owner can open; revoke a folder share; timeline entries for file changes made outside the CRM; read-only library access for analysts.
- Mail privacy: decide whether timeline excerpts of logged email follow the private-mailbox rule (today all staff see excerpts; the full stored message is limited to the mailbox owner and admins).
- Loans: decide whether the plain new-loan form must require a borrower (today it may be left blank and linked later).
- Vendors: a vendor column in deal import, with a do-not-use warning.
- Reports: the filter picker appears only after Preview (no client JS); the membership page's "older" timeline link returns to the holder.
- Import: a row that changes A to B and back to A fails on the source-record hash; friendlier labels for stage and referral differences on the batch page; a prospect row's contact matched by name is not linked to the row's company.
- Ops: test the Azure sidecar and the Windows checklist on real hosts; run `npm run e2e` in CI (needs Playwright installed there).
