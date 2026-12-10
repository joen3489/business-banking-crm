# Audit report and export controls

Every command writes an audit row (who, when, command, record, before and after). `/admin/audit` reads them.

## The report

- `/admin/audit` is open to admins. Analysts may open it too while an admin has ticked "Analysts may read the audit report" on `/admin/access`; everyone else gets the no-access page. The sidebar link (Settings, Audit report) is shown to admins and managers.
- Filters: show (Everything, Exports only, Admin actions), from and to dates (the viewer's local day), user, record type, record id or name (matches the record id or text inside the stored before and after images), field changed (Owner, Stage, Amount, Rate, Expected close date, Team, Role) and command. Entries are newest first, 50 to a page.
- Columns: when (local time), who and their role at the time, command, record (linked for companies, contacts, deals, loans, tasks and referral sources) and the change: each changed field as `before → after`, with owner and stage names and money formatted. Team, wall and link commands read as sentences: "Walled Special Assets", "Linked Portfolio Review ↔ Special Assets (share)", "Unlinked ...", "Moved team ... under ...".
- "Admin actions" lists entries made while the user held the admin role. "Exports only" lists `export.csv` entries.
- `/admin/audit.csv` downloads the filtered result, one row per entry.
- Sight: admins see every entry. An analyst sees entries for unscoped records (directory, settings, teams, exports) and for deals, loans, tasks and other work in their team sight. Entries for work that no longer exists, and for mailbox connections, mail, calendar sync and personal preferences, are left out for analysts. So are entries made by people whose home team is out of the viewer's sight (their goals, settings and exports included), and those people are missing from the User filter; entries by system actors stay.

## Export log

Every signed-in route that answers a CSV file (lists, reports, saved reports, builder, vendors, prospect lists, audit), whatever its path, is gated and recorded: the route layer decides by the response, so a CSV route cannot skip the download setting or the log. It is recorded by the `export.csv` command after the file is built: one audit row with record type `export`, the path as its id, and the filters, the data row count and the user in the after image. The recorded filters are the decoded query string with any run of four or more digits shown as `[number]` (or `[withheld]` when the text still reads as account, routing or Social Security wording), so search text never stops a download and no such number is stored. `export.csv` is internal: `/api/commands` refuses it with 403, so only a real download writes the row. A failed or refused download writes nothing. `test/export-gate.test.ts` walks every route and fails when one answers CSV outside the gate.

## Access settings

`/admin/access` (admins) holds one row, `access_settings`, changed by `accessSettings.update`:

- Analysts may read the audit report (default off).
- Who may download CSV: managers, bankers, analysts (default all on). Admins always may. A role that may not gets the no-access page on every CSV route, and the Download CSV buttons are not drawn for it. `export.csv` itself refuses the role.
