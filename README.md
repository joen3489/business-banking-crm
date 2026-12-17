# Business banking CRM

The credit union's internal CRM for business banking: companies, contacts and their roles, memberships, deals in lending and deposit pipelines, booked loans, referral sources, activity logged from Outlook, and reports. It receives conversations from the Business Banking Concept. It has its own repository (business-banking-crm), separate from the Business Banking Concept site; run commands from the repository root. The design and slice plan are in [docs/spine.md](docs/spine.md); the build rules are in [CLAUDE.md](CLAUDE.md).

## Run

- Checks: `npm ci`, then `npm run verify` (format, lint, type check, tests). Node 24.
- Local server, signed in as a fixed admin: `npm run dev`, then open http://127.0.0.1:4410.
- Production settings: [docs/deploy.md](docs/deploy.md).

## Start here

**Users**

- [Onboarding and setup](docs/guides/onboarding.md): from install to 25 people using it every day: setup, security, data, the go-live checklist, the rollout plan and training by role.
- [Getting started](docs/guides/getting-started.md): what the CRM is for, signing in, the layout, Outlook privacy and roles.
- [Banker guide](docs/guides/banker.md): daily work on deals, contacts, email, files and prospecting.
- [Manager guide](docs/guides/manager.md): team pipeline, reassigning, reports, pipelines and templates.
- [Admin guide](docs/guides/admin.md): users, choice lists, custom fields, imports and feature switches.
- [Analyst guide](docs/guides/analyst.md): read-only access, reports and exports.
- [Vendors](docs/vendors.md): appraisers, title companies and other third parties, and what they are engaged for on deals.

**Leadership**

- [Implementation plan](docs/implementation-plan.md): the plan, owners and decisions.
- [Demo script](docs/guides/demo-script.md): a 15-minute walk-through in demo mode.

**IT**

- [Onboarding and setup](docs/guides/onboarding.md): part one is the setup checklist for IT and the first admin.
- [self-hosting](docs/self-hosting.md): running the CRM on an internal VM with Docker or Node, Entra setup, backups, upgrades and monitoring.
- [deploy](docs/deploy.md): the Railway service and backups.
- [auth](docs/auth.md): Microsoft Entra ID sign-in, roles and user administration.

**Developers**

- [spine](docs/spine.md): the design and slice plan.
- [foundation](docs/foundation.md): migrations, the command gateway, the page shell.
- [mobile](docs/mobile.md): the iPhone layout, the bottom tab bar and Add to Home Screen.
- [demo](docs/demo.md): demo mode, `npm run demo`, the sample users and the demo Microsoft provider.
- [mail](docs/mail.md): the Outlook connection, sealed tokens and the access-token helper.
- [calendar](docs/calendar.md): calendar sync, meetings on timelines and Upcoming meetings on Today.
- [files](docs/files.md): OneDrive folders on deals, companies and contacts, the checklist and uploads.
- [email](docs/email.md): sending from a record through the banker's mailbox, merge fields and templates.
- [sequences](docs/sequences.md): email sequences, enrollment, send rules and stop rules.
- [activities](docs/activities.md): the timeline of calls, meetings and notes.
- [sensitive-data](docs/sensitive-data.md): the sensitive-number screen on every text field, and admin redaction.
- [tasks](docs/tasks.md): tasks, the task queue and the Today page.
- [directory](docs/directory.md): companies, contacts, emails and phones, and roles at companies.
- [cards](docs/cards.md): business cards into contacts, events (where you met), the card reader and the follow-up task.
- [members](docs/members.md): memberships and lifecycle, the Members list, search and duplicates.
- [teams](docs/teams.md): units, walls and links, and the `Sight`, `visibleSql` and `requireVisible` helpers every read of work goes through.
- [goals](docs/goals.md): goals by banker and team, the forecast category, the forecast report and weekly snapshots.
- [audit](docs/audit.md): the audit report, the CSV export log and who may download CSV or read the report.
- [deals](docs/deals.md): pipelines, stages, deals and deal history.
- [loans](docs/loans.md): loans, guarantors, booking from a won deal and key dates.
- [referral-sources](docs/referral-sources.md): referral sources, attribution on deals and companies, and the thank-you task.
- [prospecting](docs/prospecting.md): prospect lists, follow-up tasks, last contacted and the not-contacted filter.
- [reports](docs/reports.md): the built-in reports, saved reports and the report builder.
- [configuration](docs/configuration.md): admin-managed choice lists, custom fields, pipelines and email templates.
- [import](docs/import.md): CSV import with dry run, source records and duplicate listing.
- [e2e](docs/e2e.md): scripted browser journeys that click through the demo the way a person does.
- [concept-intake](docs/concept-intake.md): the signed endpoint the Business Banking Concept posts conversations to.
