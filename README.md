# Business banking CRM

The credit union's internal CRM for business banking: companies, contacts and their roles, memberships, deals in lending and deposit pipelines, booked loans, referral sources, activity logged from Outlook, and reports. It receives conversations from the Business Banking Concept. It lives in `crm/` of the Business Banking Concept repository and is its own Node project: run commands from `crm/`. The design and slice plan are in [docs/spine.md](docs/spine.md); the build rules are in [CLAUDE.md](CLAUDE.md).

## Run

- Checks: `npm ci`, then `npm run verify` (format, lint, type check, tests). Node 24.
- Local server, signed in as a fixed admin: `npm run dev`, then open http://127.0.0.1:4410.
- Production settings: [docs/deploy.md](docs/deploy.md).

## Docs

- [foundation](docs/foundation.md): migrations, the command gateway, the page shell.
- [deploy](docs/deploy.md): the Railway service and backups.
- [self-hosting](docs/self-hosting.md): running the CRM on an internal VM with Docker or Node, Entra setup, backups, upgrades and monitoring.
- [auth](docs/auth.md): Microsoft Entra ID sign-in, roles and user administration.
- [mail](docs/mail.md): the Outlook connection, sealed tokens and the access-token helper.
- [files](docs/files.md): OneDrive folders on deals, companies and contacts, the checklist and uploads.
- [email](docs/email.md): sending from a record through the banker's mailbox, merge fields and templates.
- [activities](docs/activities.md): the timeline of calls, meetings and notes.
- [tasks](docs/tasks.md): tasks, the task queue and the Today page.
- [directory](docs/directory.md): companies, contacts, emails and phones, and roles at companies.
- [import](docs/import.md): CSV import with dry run, source records and duplicate listing.
- [deals](docs/deals.md): pipelines, stages, deals and deal history.
- [loans](docs/loans.md): loans, guarantors, booking from a won deal and key dates.
- [members](docs/members.md): memberships and lifecycle, the Members list, search and duplicates.
- [referral-sources](docs/referral-sources.md): referral sources, attribution on deals and companies, and the thank-you task.
- [reports](docs/reports.md): the built-in pipeline, conversion, cycle time, referral, maturity and activity reports.
- [concept-intake](docs/concept-intake.md): the signed endpoint the Business Banking Concept posts conversations to.
- [reports](docs/reports.md): the built-in reports, saved reports and the report builder.
- [demo](docs/demo.md): demo mode, `npm run demo`, the sample users and the demo Microsoft provider.
- [calendar](docs/calendar.md): calendar sync, meetings on timelines and Upcoming meetings on Today.
- [configuration](docs/configuration.md): admin-managed choice lists, custom fields and pipelines.
- [prospecting](docs/prospecting.md): prospect lists, follow-up tasks, last contacted and the not-contacted filter.
