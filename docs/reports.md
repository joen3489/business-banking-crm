# Reports

Built-in reports, all read-only (no commands). Every signed-in role can open them. `/reports` lists them. Each report has a page with a GET filter form and a CSV twin at `/reports/<name>.csv` that takes the same query string. The CSV holds the same rows as the table: money in dollars, rates in percent. Reports with several tables take `?section=<slug>` on the CSV (the first table is the default).

Date range filters (`from`, `to`, both inclusive) default to the current quarter; a missing, malformed or reversed range falls back to it. Owner is `mine`, `unassigned` or a user id; branch is the borrower company's branch.

| Report | Page | What it counts |
| --- | --- | --- |
| Pipeline | `/reports/pipeline` | Open deals per pipeline and stage: count, amount, weighted amount, share of weighted. Filters: pipeline, owner, product, expected close. It uses the board's own query, so each pipeline's total row equals its board for the same filters. |
| Conversion | `/reports/conversion` | Per pipeline: deals created in the range; deals won and lost (closed in the range); win rate; average and median days from creation to close. A second table (`lost-reasons`) breaks lost deals down by the member's outcome. |
| Cycle time | `/reports/cycle-time` | Per open stage: deals that entered it in the range and the average days they stayed, from `deal_events` (a deal still in a stage counts to today). |
| Referral sources | `/reports/referrals` | Per source: deals referred (by referral date, else creation date), wins and won amount, booked loans (pending excluded) and their current balance. With no dates chosen the range is the last 12 months. |
| Maturities | `/reports/maturities` | Booked, open loans maturing or with an annual review due: past due, within 30, 31 to 60, 61 to 90 and 91 to 180 days, by officer and branch (the borrower's branch, else the officer's). A third table (`loans`) lists the loans behind the counts. The date range does not apply. |
| Banker activity | `/reports/activity` | Per banker: calls, meetings, emails logged and notes (hidden activities excluded), tasks completed, deals created and deals won in the range, then prospect entries worked (entries whose status is past New and that changed in the range, on lists the banker owns) and new pipeline (the amount of deals created in the range). Calls, meetings, emails and notes link to `/activities` filtered by kind, banker and dates; tasks completed link to the banker's Done tasks (the last 30 days). A second table, "Weekly trend, last 8 weeks", counts each banker's logged activities per week (Monday to Sunday). Counts only; no message content. Bankers see their own row and the rows of bankers in the same branch (a banker with no branch sees only their own); admins, managers and analysts see every banker's. The banker filter narrows either view and never widens a banker's. |
| Forecast | `/reports/forecast` | Closed won, commit, best case and pipeline against goal by month, quarter and year, per banker and team, with changes since an earlier week. See [goals](goals.md). Filters: period, team, compare with week of. |

## Teams

Every report counts only work the viewer sees (`visibleSql`): totals, CSV rows, stage counts, banker counts and booked-loan figures never include another walled team's deals, loans, activities or tasks. Pipeline, Conversion, Cycle time, Referral sources, Maturities, Banker activity and Forecast take a `team` control (`?team=<unit id>`): work stamped in that unit or below it. It only narrows what the viewer already sees, and its list offers only units the viewer sees. Branch stays a separate, directory-level filter. Missing required fields lists only visible deals and loans.

Rates show a bar made of CSS classes (`bar-0` to `bar-20`, in 5 percent steps) in `src/http/static/reports.css`.

Code: queries in `src/reports/` (one file per report, `registry.ts` lists them), pages in `src/http/pages/report-shell.ts`, routes in `src/http/report-routes.ts`. Tests: `test/reports-pages.test.ts`, `test/reports-data.test.ts`.

## Saved reports and the report builder

`/reports/builder` (every staff role) builds a report on one object: deals, companies, contacts, loans, memberships, activities, tasks or referral sources. The query string holds the definition (`object`, repeated `col`, up to three filters `f0field`/`f0op`/`f0value`/`f0value2`, `group`, `group2`, `sort`, `dir`, `limit`) and the page previews it.

- **Relative dates.** The operator "Relative date" on any date field takes today, this week (Monday to Sunday), this month, this quarter, this year, last month, last quarter or the next 30, 60 or 90 days, and is worked out from today on every run, so a saved report always shows the current period.
- **Grouping.** A date field can be grouped by month (`2026-12`) or quarter (`2026-Q4`) as well as by day. "Then by" adds a second grouping. Grouped reports show the count and a total of each money column chosen; on Deals, the Weighted amount column (amount times stage probability) gives a weighted total.
- **Deal pace fields.** Deals offer Days in stage, Last activity, Next task and Next task due as columns, filters and groups, limited to the activities and tasks the viewer sees.
- **Saved reports.** Definitions saved earlier (no `group2`) load and run unchanged.

- **Allow-list.** `src/reports/builder-fields.ts` holds one table per object: key, label, SQL expression, type (money, bps, date, text, number, user, vocab). Joined fields such as the deal's company, pipeline, stage, owner and referral source name and kind are included. All SQL is assembled from these literals; filter values are bound parameters. Mail tables, tokens, sessions, the audit log and Entra ids are not reachable. Activities offer kind, date, origin, direction, call outcome, minutes, who logged it and linked record names, never a subject or body. Hidden activities and archived companies and contacts are left out.
- **Filters.** Operators `eq`, `neq`, `in` (comma-separated, up to 20), `gte`, `lte`, `between`, `empty`, `not_empty`. Money is typed in dollars, rates in percent, dates as YYYY-MM-DD; a value that does not fit is refused with 400. Text comparisons ignore case.
- **Choice pickers.** Once a filter's field is chosen and Preview pressed, its value is a choice list: the vocabulary (built-in or a custom choice list) for vocabulary fields, with a multi-select for `in`; the user list for owner and other user fields. Other fields keep a text box. The pickers are plain selects, so the query carries ids and keys.
- **Fixed vocabularies.** Task status and priority, loan status, company and contact lifecycle, and activity kind, origin and direction are choice fields. Their values are constants in `src/domain/vocab.ts` (not admin lists) and `test/report-users-members.test.ts` asserts each equals the schema CHECK.
- **User filters.** The choice list starts with "Me (whoever runs the report)", stored as `@me` and resolved to the viewer on every run (builder preview, saved report page and CSV), so a shared report shows each viewer their own rows; `@me` with no viewer is a 400. With more than 200 users the value is a text box: on Preview a name or email (case-insensitive, an exact match wins) is replaced by the user's id; no match shows "No user matches" and several show "Several match: ..." with names and emails, and the preview is not run. The box shows the user's email once resolved.
- **Changing object.** The "Change object" button reloads the builder with only the new object, dropping columns, filters, grouping and sort. Preview after switching the object select does the same (the form carries the previous object in `from_object`). The saved report being edited stays.
- **Record links.** In list reports (not grouped) the name column links to the record page (deal, company, contact, loan number, task title, referral source); with no name column chosen, the first column links. Memberships link to the membership page (`/members/:id`); activities have no record page and show no links. CSV holds plain text.
- **Grouping.** One group field gives a count and a total for each selected money column. Sorting is by the group, the count or a money total. Rows are limited to 5000 (1000 by default).
- **Sight.** Deals, loans, activities and tasks rows are limited to the viewer's sight. Joined deals (the loan's deal, the task's deal, the deal names on an activity) show empty when the viewer cannot see them, and counts of deals per referral source count visible deals. Deals, loans, tasks and activities offer a `Team` column to show or group by. A saved report stores only the definition: each viewer, in the CSV too, runs it with their own sight. Code with no viewer (tests, system jobs) sees every unit.
- **Definition.** JSON with `schemaVersion: 1`, stored in `saved_reports.definition`. A definition naming an unknown object or field is refused with 400.

Commands: `report.save` (every staff role; the owner is the actor), `report.update` and `report.archive` (owner or admin, versioned). Shared reports are visible to all staff; private ones to the owner and admins, and to everyone else they are 404.

Pages: the `/reports` index lists saved reports (mine and shared); `/reports/saved/:id` runs one, with an Edit link for the owner and admins; `/reports/saved/:id.csv` downloads it (money in dollars). Posts: `/reports/saved`, `/reports/saved/:id/update`, `/reports/saved/:id/archive`.

Code: `src/reports/builder-*.ts`, `src/commands/reports.ts`, `src/http/pages/report-builder.ts`. Tests: `test/report-builder.test.ts`.
