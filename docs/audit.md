# Audit report and export controls

Every command writes an audit row (who, when, command, record, before and after). `/admin/audit` reads them.

## The report

- `/admin/audit` is open to admins. Analysts may open it too while an admin has ticked "Analysts may read the audit report" on `/admin/access`; everyone else gets the no-access page. The sidebar link (Settings, Audit report) is shown to admins and managers.
- Filters: show (Everything, Exports only, Admin actions), from and to dates (the viewer's local day), user, record type, record id or name (matches the record id or text inside the stored before and after images), field changed (Owner, Stage, Amount, Rate, Expected close date, Team, Role) and command. Entries are newest first, 50 to a page.
- Columns: when (local time), who and their role at the time, command, record (linked for companies, contacts, deals, loans, tasks and referral sources) and the change: each changed field as `before → after`, with owner and stage names and money formatted. Team, wall and link commands read as sentences: "Walled Special Assets", "Linked Portfolio Review ↔ Special Assets (share)", "Unlinked ...", "Moved team ... under ...".
- "Admin actions" lists entries made while the user held the admin role. "Exports only" lists `export.csv` entries.
- `/admin/audit.csv` downloads the filtered result, one row per entry.
- Sight: admins see every entry. An analyst sees entries for unscoped records (directory, settings, teams, exports) and for deals, loans, tasks and other work in their team sight. Entries for work that no longer exists, and for mailbox connections, mail, calendar sync and personal preferences, are left out for analysts.

## Export log

Every GET route ending `.csv` (lists, reports, saved reports, builder, vendors, audit) is recorded by the `export.csv` command after the file is built: one audit row with record type `export`, the path as its id, and the filters, the data row count and the user in the after image. A failed or refused download writes nothing.

## Access settings

`/admin/access` (admins) holds one row, `access_settings`, changed by `accessSettings.update`:

- Analysts may read the audit report (default off).
- Who may download CSV: managers, bankers, analysts (default all on). Admins always may. A role that may not gets the no-access page on every CSV route, and the Download CSV buttons are not drawn for it. `export.csv` itself refuses the role.
