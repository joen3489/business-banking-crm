# Implementation plan: from demo to production

This page is for the sponsor, information security, IT and the commercial business group's leadership. It covers how demo mode differs from production, what must happen before real member data enters the CRM, and the plan to get there.

The CRM is built in house and runs on the credit union's own server. It needs no AI service to run. Its ongoing costs are one server, the time to maintain the code, and the Microsoft 365 licences staff already hold.

## Demo mode and production

| Area | Demo mode (`npm run demo`) | Production |
| --- | --- | --- |
| Where it runs | A laptop or test server, port 3000 | An internal VM behind the credit union's web proxy, with HTTPS ([self-hosting](self-hosting.md)) |
| Sign-in | Pick one of seven sample users | Microsoft Entra ID single sign-on with the staff member's own account; roles come from Entra groups ([auth](auth.md)) |
| Data | Fictional companies, contacts, deals, loans, mail and meetings; the database is rebuilt on every start | Real records imported from today's spreadsheets and HubSpot exports ([import](import.md)); never rebuilt |
| Outlook mail logging | Built-in fictional mailboxes | Each banker connects their own mailbox (Mail.Read) |
| OneDrive files | A fictional in-memory OneDrive | The banker's own OneDrive, turned on with `CRM_MS_FILES=1` after Files.ReadWrite is approved |
| Team library | A fictional library with Marketing and Collateral folders | The shared SharePoint library an admin pastes in Settings, read with each person's own permissions once Sites.Selected (or Files.ReadWrite.All, set with `CRM_MS_LIBRARY_SCOPE`) is approved and `CRM_MS_LIBRARY=1` is set; an admin finds the site by name in Settings |
| Calendar | Fictional meetings | The banker's calendar, turned on with `CRM_MS_CALENDAR=1` after Calendars.Read is approved |
| Sending email and sequences | Sends go to a fictional outbox and never leave the machine | Sent from the banker's own mailbox, turned on with `CRM_MS_SEND=1` after Mail.Send is approved |
| Backups | None (data is throwaway) | Nightly checked backups to a file share, 14 daily and 8 weekly copies, plus a monthly restore drill |
| Safeguards | Navy "Demo: fictional test data" bar on every page; demo mode refuses to start in production or alongside real Microsoft credentials | Production settings refuse local and demo sign-in |

The two modes run the same code. Demo mode only swaps sign-in and the Microsoft connection for built-in test versions.

## What is built and verified today

- Every feature in the [spine](spine.md) Phase 2 table: Today work queue, deals and pipelines, contacts and companies with roles on deals, loans and key dates, referral sources, prospecting lists, reports and the report builder, admin-managed choice lists and custom fields, Outlook mail logging, OneDrive files, calendar, email from the CRM with templates, sequences, CSV import, seamless Entra sign-in and the self-hosting kit, and the shared team Library page.
- Teams and data segregation: admins build a team tree in the CRM, wall a team off when its work must stay private, and link teams that should or should not see each other; managers see down their own line. Companies, contacts and referral sources stay shared.
- Wave 5, from an independent buyer review and banker and manager walk-throughs: loan terms on deals, goals and a forecast, a manager team view, an audit report with export controls, admin redaction of sensitive data, a screen that refuses account, routing and Social Security numbers in every free-text field, and a handover tool for a departing banker.
- About 1,000 automated tests run on every change: formatting, lint, type check and behaviour, including the privacy rules (another banker's mailbox is always refused, and mail with account, routing or Social Security numbers is never stored), and team guards that visit every page and run every command as each role to prove a walled team's work never shows.
- An access review page (who has access, walls seen into, inactive over 90 days, a "Reviewed by, on" sign-off in the audit log and a CSV) and an admin-set retention schedule per data type, applied by the daily housekeeping; the periods themselves are the owner's and compliance's decision ([audit](audit.md#retention)).
- Demo mode has been exercised end to end in a browser, and nine scripted browser journeys (banker, files, business card, prospecting, vendors, manager, admin, analyst and dark mode) now repeat that walk-through on demand with `npm run e2e`; see [e2e](e2e.md).

## What production still needs

These items are not code. They are approvals, setup and checks that a real deployment needs.

| Item | Owner | Why |
| --- | --- | --- |
| Executive sponsor and product owner named | Commercial business group | Decides priorities and signs off each phase |
| Information security review | Information security | Data classification, the Entra app registration, each Microsoft permission, the hosting design, retention |
| Independent security test of the running app | Information security or a tester they choose | The code has automated security tests, but no outside penetration test yet |
| Hosting decision and VM | IT | The [hosting checklist](self-hosting.md#11-hosting-decision-checklist) settles VM, App Service or Container Apps |
| Practice install from the guide | IT | The Docker, systemd, IIS and Windows steps are written but not yet run on credit union infrastructure |
| Entra app registration | IT (Entra admin) | Redirect URIs, app roles assigned to groups, delegated permissions per feature |
| Backup target and restore drill | IT | A file share or Azure Blob; one successful restore before go-live |
| Data retention and records policy | Compliance | How long logged mail, activities and closed deals are kept |
| Import mapping | Product owner with one banker | Which spreadsheets and HubSpot exports come in, and how their columns map |
| Accessibility check | Product owner | A keyboard and screen-reader pass on the main pages |
| Business card photo reading (`CRM_OCR`) | IT, with information security | IT installs Tesseract on the server and turns the setting on; information security approves storing card photos in staff OneDrives. Pasting card text works without either |
| Tableau service account and token | IT | A read-only Tableau service account, its personal access token and a network path from the CRM server to Tableau; information security approves the read-only token |
| Tableau reports and columns | Data governance | Choose the reports and columns the CRM keeps; confirm no account, routing or Social Security numbers are among them |
| Support and maintenance owner | AI lab or IT | Who fixes issues, applies upgrades and reviews code changes |

## Plan and timeline

This is a planning estimate in weeks from the sponsor's go-ahead. Approvals usually set the pace, so the phases overlap. Mail logging can launch while the other Microsoft features wait for approval, because each one has its own switch.

| Weeks | Phase | Work | Done when |
| --- | --- | --- | --- |
| 0 | Demo and decision | Leadership demo with the [demo script](guides/demo-script.md); sponsor and product owner named | Go-ahead to start approvals |
| 1–4 | Approvals | Information security review of the design and the Mail.Read permission; hosting decision; retention policy; the other permissions (Files.ReadWrite, Sites.Selected for the team library, Calendars.Read, Mail.Send) submitted for review | Written approval to pilot with mail logging on an internal VM |
| 3–6 | Infrastructure | VM built; practice install from the guide; HTTPS through the proxy; Entra app registered with app roles assigned to groups; backups to the file share; restore drill; monitoring on `/healthz`; security test of the installed app | IT signs off the install, the restore drill and the security test |
| 5–7 | Configuration and data | Admins set choice lists, pipelines, stages and custom fields in Settings; dry-run import of real spreadsheets and HubSpot exports; fix mapping issues; final import | Imported counts match the sources; the product owner spot-checks 20 records |
| 7–11 | Pilot | 3 to 5 bankers and one manager use the CRM daily with mail logging; one 60-minute training session using the [user guides](guides/getting-started.md); weekly feedback; fixes shipped weekly | Pilot exit criteria below are met |
| 9–14 | Feature switch-on | As each permission is approved, turn on files, then calendar, then sending and sequences, one at a time, each for the pilot group first | Each feature has run for two weeks in the pilot with no data or privacy issue |
| 12–16 | Rollout | Remaining commercial bankers trained and connected; old spreadsheets frozen as read-only; HubSpot or spreadsheet use stops for pipeline tracking | Whole team on the CRM; product owner signs off |
| 16+ | Run | Monthly upgrade window; monthly restore drill; quarterly access review of roles and Entra groups; new fields and lists by admins, not developers | Ongoing |

### Pilot exit criteria

- Every pilot banker logs in through Microsoft without a separate password.
- Every open deal in the pilot group is in the CRM, and the weekly pipeline meeting runs from the pipeline board and reports instead of a spreadsheet.
- Mail with contacts is logged automatically, and no banker reports a message logged that should not have been.
- No unplanned outage longer than one business day, and the restore drill has passed.
- The product owner has made at least one configuration change (a field or a choice) without a developer.

## Roles

| Role | Responsibility |
| --- | --- |
| Executive sponsor | Approves the plan and the go-live, removes blockers |
| Product owner (commercial business group) | Priorities, configuration, data mapping, training, sign-off of each phase |
| Information security | Reviews the design, permissions and security test; approves each Microsoft permission |
| IT infrastructure | VM, proxy, Entra app registration, backups, monitoring, upgrades |
| Compliance | Retention and records policy; confirms lost reasons record the member's outcome, never a credit decision |
| Maintainer (AI lab or IT) | Code changes, reviews, releases; follows the slice plan in the [spine](spine.md) |
| Pilot bankers | Daily use, feedback, first-line champions for the rollout |

## Risks and how they are handled

| Risk | Handling |
| --- | --- |
| A Microsoft permission is not approved | Each feature has its own switch; the CRM runs fully without it, and mail logging alone covers the core need |
| Logged mail holds sensitive member data | Mail with account, routing or Social Security numbers, private mail, and mail with no matching contact are never stored; bankers can exclude addresses and mark mail "CRM private" |
| Files hold sensitive data | The CRM never stores file contents; files stay in OneDrive, and every listing uses the viewer's own Microsoft permissions |
| Sequences email someone who replied | Sequences stop on reply or a booked meeting before the next step, respect sending hours and daily limits, and never send twice on a retry |
| Data loss | Nightly checked backups with rotation, monthly restore drills, and the database is a single file that is easy to copy |
| Staff turnover | Deal folders stay in OneDrive under the credit union's retention; team material lives in a shared library; records keep their history |
| Dependence on the people who built it | Plain TypeScript with no framework, about 1,000 tests, one doc per module, and admin settings for routine changes |
| Adoption | A small pilot first, a short training session, Today as the daily starting page, and automatic logging so bankers type less than they do today |

## Costs

| Cost | Notes |
| --- | --- |
| Server | One small internal VM (2 vCPU, 4 GB memory, 20 GB disk for a team of about 25), or the Azure equivalent |
| Licences | None beyond the Microsoft 365 licences staff already hold; the CRM has no per-seat fee |
| People | IT time for install and upkeep; maintainer time for fixes and new slices; product owner time for configuration and training |
| AI services | None. The CRM is deterministic code and needs no AI service to run |

## Related pages

- [Demo mode](demo.md), and the [demo script](guides/demo-script.md) for presenting it.
- [User guides](guides/getting-started.md) for bankers, managers, admins and analysts.
- [Self-hosting](self-hosting.md) and [deploy](deploy.md) for IT.
- [Auth](auth.md) for sign-in and roles.
- [Spine](spine.md) for the design and the slice plan.
