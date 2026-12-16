# Analyst guide

Analysts can read every company, contact, deal, loan, task and report. They cannot create or edit records, move or close deals, log calls, send email or connect Outlook. They can work tasks and build and save reports. If you can only look, you cannot break anything.

Journeys:

1. [Find your way around](#1-find-your-way-around)
2. [Built-in reports](#2-built-in-reports)
3. [The report builder](#3-the-report-builder)
4. [Saved reports](#4-saved-reports)
5. [CSV exports](#5-csv-exports)

## 1. Find your way around

**Goal.** Look up the facts behind a number.

**Steps.**

1. Sign in with Microsoft (see [getting started](getting-started.md)). Your name menu at the top right shows "Analyst". There is no **New** button.
2. Use the search box to find a company, contact, deal or loan.
3. Open a deal. You see the summary, the timeline of calls, meetings and emails, the people, files, tasks and the Changes card. The buttons to log, move, win or lose are not shown.
4. Browse **Deals**, **Pipeline boards**, **Companies**, **Contacts**, **Members**, **Loans**, **Key dates** and **Referral sources** with their filters.

**Tips.**

- Your Today page is a report desk: **Data quality** (open records missing a required field, possible duplicate companies and contacts, the last import and the last Tableau read), your **Saved reports** and the built-in **Reports** you can open. Tasks you own appear below it when they are overdue or due today.
- You can see an email or meeting that was logged from a banker's Outlook, because it is part of the record's timeline. You cannot see anyone's mailbox connection, settings or skipped mail.
- Settings pages (Users, Choice lists, Pipelines and so on) are for managers and admins; they are not in your sidebar.

## 2. Built-in reports

**Goal.** Answer the common questions in one click.

**Steps.**

1. Open **Reports**.
2. Choose one: **Pipeline** (open deals by stage), **Conversion** (created, won, lost, win rate, days to close, lost reasons), **Cycle time** (days in each stage), **Referral sources**, **Maturities and reviews** and **Banker activity** (counts per banker).
3. Set the filters and click **Filter**. Date ranges default to the current quarter.

![The Reports page listing the built-in and saved reports](img/reports-index.png)

**Tips.**

- The Pipeline report's totals match the pipeline board for the same filters.
- Banker activity shows counts of calls, meetings, emails logged and notes, never message content. You see every banker.
- Maturities and reviews ignore the date range.

## 3. The report builder

**Goal.** Ask a question the built-ins do not answer.

**Steps.**

1. On **Reports**, click **New report**.
2. Under **Report on**, choose deals, companies, contacts, loans, memberships, activities, tasks or referral sources.
3. Tick the Columns you want. Optionally set Group by (you get a count and totals), Sort by, Direction and Row limit.
4. Add up to three filters: choose a field, an operator (Eq, Neq, In, Gte, Lte, Between, Contains, Empty, Not empty) and a value. Type money in dollars, rates in percent and dates as YYYY-MM-DD.
5. Click **Preview**. The rows appear under the form. Each row's name links to its record.
6. To report on another object, change **Report on** and click **Change object**: it clears the columns and filters of the old object. After you pick a filter's field and click **Preview**, its value becomes a choice list (or a user list for owners).

**Tips.**

- On a user filter (owner, officer, logged by) choose **Me (whoever runs the report)**: a shared saved report then shows each person their own rows. With more than 200 users the value is a text box: type a name, an email or @me. If nobody or several people match, the page says so instead of guessing.
- Status, priority, lifecycle, kind, origin and direction filters are choice lists. In a memberships report the member number links to the membership page.
- Custom fields that admins have added are available as columns, filters and groupings.
- Mail, tokens and message text are never available. Activities show kind, date and who logged them, not subjects or bodies.
- Hidden activities and archived companies and contacts are left out.

## 4. Saved reports

**Goal.** Keep a report to run again, and share it.

**Steps.**

1. With a preview on screen, scroll to **Save report**. Type a name. Tick **Shared with all staff** if others should see it. Click **Save report**.
2. Saved reports are listed at the foot of **Reports**, with who shared them. Click a name to run it with current data.
3. If you own it, click **Edit** on the report to change it.

**Tips.**

- A private report is visible only to you and admins. A shared one is visible to all staff.
- Two reports are saved in the demo: "Open deals by expected close" and "Loans maturing soonest".

## 5. CSV exports

**Goal.** Take the numbers into a spreadsheet.

**Steps.**

1. Look for **Download CSV** at the top of a list or report: Deals, Contacts, Members, Loans, Referral sources, Tasks, each built-in report and each saved report.
2. Set the filters first. The file holds the same rows as the table, not just the visible page.
3. Open it in Excel. Money is in dollars and rates in percent.

**Tips.**

- Treat exports as credit union data: save them only where the policy allows, and delete them when finished.
- A report with several tables downloads the first table by default.
