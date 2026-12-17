# Manager guide

Managers do everything bankers do (see the [banker guide](banker.md)) and also see the work of their whole line of teams. Managers can reassign owners, reopen deals, change pipelines, stages, stage rules, stage tasks and products, manage shared email templates, and read every banker's activity report.

Journeys:

1. [See the team pipeline](#1-see-the-team-pipeline)
2. [Reassign owners](#2-reassign-owners)
3. [Reports](#3-reports)
4. [Manage pipelines and stages](#4-manage-pipelines-and-stages)
5. [Shared email templates](#5-shared-email-templates)
6. [Reopen a deal](#6-reopen-a-deal)
7. [Coach with activity reports](#7-coach-with-activity-reports)
8. [Approve and review vendors](#8-approve-and-review-vendors)
9. [See down your line](#9-see-down-your-line)
10. [Set goals and read the forecast](#10-set-goals-and-read-the-forecast)
11. [Find who changed a deal](#11-find-who-changed-a-deal)
12. [Look up companies and find their people](#12-look-up-companies-and-find-their-people)

## 1. See the team pipeline

**Goal.** Know where the team's pipeline stands and which deals are stuck.

**Steps.**

1. Open **Today**. It opens on the team: one row of five tiles shows your team's open deals, weighted pipeline, booked this quarter against the team goal, deals won this month and calls this week; meetings this week and other figures are in the **This week and this month** line under Closing soon. **Team pipeline** and **Team key dates** (overdue and the next 30 days, as on Key dates) follow. In Team key dates the company name opens the company, the loan opens the loan, and the banker's name opens Key dates filtered to that banker. Use **Mine | Team** above the tiles to see your own work instead; Today remembers your choice. **Stuck** lists every deal in your line that is quiet, has no next step or is past its close date, grouped by banker; click a banker to open their deals with the Needs attention filter. **Closing soon** lists deals due within 14 days that are not stuck. **Relationships due for a touch** lists the tiered companies of the bankers in your line that are past their contact rhythm, grouped by banker; click a banker for their list. **Maturing with no renewal started** lists your team's loans maturing within the look-ahead window (or past maturity) with no renewal deal; set the window at Settings, **Loan settings** (default 120 days).
2. Open **Boards** (under Sales). Use the tabs for each pipeline. Filter by owner (Anyone, Mine, Unassigned or a person), product, product family and expected close (this month or quarter).
3. Each column header shows the deal count, total and weighted total. Each card shows days in stage (a warning past 30 days) and the expected close (a warning once it is past).
Relationship boards add up, in each column header, the open product deals of the relationships in it. Merging two companies keeps all their relationships open; the merge preview lists them.
4. To prepare a 1:1, click **Prepare for 1:1** beside a banker's name on Today (in Stuck, or in Team pipeline). **My pipeline** opens on that banker's open deals by stage, what changed since last week and what is stuck, and it prints on letter paper. The picker on that page switches to another banker you can see, or to **Team**.
5. Open **Deals** and filter by owner, status, days in stage, days without activity or Needs attention for a list you can download with **Download CSV**. The list shows probability, weighted amount, days in stage, last activity and the next open task. The **Tasks** page has a **Team** tab with everyone's open tasks.

![Today for a manager, with the Team pipeline table](img/manager-today.png)

**Tips.**

- Pipeline and Forecast under Reports open on everything you see; a banker opening them sees their own deals first. Report tables show whole dollars, and CSV downloads keep cents.
- The Team view counts every deal and activity you can see. The Mine view counts only deals you own; a manager who owns none sees zeros there.
- Each column header shows the deals, amount and weighted amount. The won and lost counts above the columns cover the last 30 days and link to the matching deal lists. A **Stuck** flag on a card uses the same rule as Today. **Compact** hides next steps for a faster read in the pipeline meeting.

**Email digests.** Under your name, **Daily digest** also offers "Also email me the executive summary on Monday at 7 AM": the quarter's figures and the top 10 open deals as plain text, with a link to the page, sent from your own Outlook to you. See [daily digest](../digest.md).

## 2. Reassign owners

**Goal.** Give a deal to the right banker.

**Steps.**

1. Open the deal. In the **Owner** card at the right, choose a person in **Owner** (or clear it to make the deal Unassigned) and click **Set owner**.
2. The change appears in the deal's Changes card.
3. Companies and contacts have an owner in the same place (**Details**, then **Owner**).
   To move several at once, tick the rows on **Deals**, **Companies** or **Contacts**, choose a person (only people on teams you manage are offered) and click **Set owner**. The page says "Moved 5 deals to Tom Reyes"; click **Undo** to put them back. Records that could not move, such as a company whose manager Tableau sets, are listed with the reason.
4. For a single task, open it and use its reassign form; the task goes to the person you choose.

**Tips.**

- Bankers can only take a deal that has no owner. Only managers reassign.
- A deal's open tasks follow its new owner; finished tasks stay.
- If the new owner is in a team you cannot see, you are asked to confirm first: you will no longer see the deal, and only an admin or a manager above that team can move it back.
- When a banker leaves, open **Settings**, **Users**, click **Hand over work** on their row, choose who receives it, check the preview and click **Hand over**. Deals, open tasks, loans, companies, referral sources, prospect lists, personal sequences and enrollments move together. Deals, loans, lists, sequences and enrollments that belong to a team outside your line stay with the person; the page tells you how many, and that team's manager or an admin moves them. A loan moves into the new officer's team so they can open it. **Settings**, **Teams** shows your own line of teams, read only.
- Key dates follow the loan officer; anniversaries follow the member's owner. Ticklers follow the loan officer too.
- Pipeline and Forecast have a **Deals** filter: **New money**, **Renewals** or **All**, so renewals do not read as growth. Maturities shows each maturity's renewal status and a Ticklers due table.

## 3. Reports

**Goal.** Get numbers you can trust, and keep the ones you use.

**Steps.**

1. Open **Reports**. The built-in reports are Pipeline, Conversion, Cycle time, Referral sources, Maturities and reviews, Banker activity, Book of business, Relationships, Concentration and Missing required fields. Book of business shows each relationship manager's clients, Tableau figures (each column names its feed, and a line under the table gives the date), open pipeline on their clients and recent activity; click a manager for their clients.
2. Open one (on Banker activity, managers see every banker; bankers see their own branch), set the filters (a date range, owner, product) and click **Filter**. The default range is the current quarter.
3. Click **Download CSV** for a spreadsheet of the same rows.
4. For a question the built-ins do not answer, click **New report** (the report builder). Choose what to report on (deals, companies, contacts, loans, memberships, activities, tasks or referral sources), tick the columns (grouped under Deal, Company, Owner and team and so on), add up to three filters ("is", "is not", "is one of", "at least", "at most", "between"), optionally group, and click **Preview**. To switch objects, click **Change object**. Filter values become choice lists after you pick the field and Preview (Stage and Pipeline too), and each row's name and its company link to their records.
5. To keep it, type a name under **Save report**, tick **Shared with all staff** if the team should see it, and click **Save report**.
6. Saved reports are listed on the Reports page. Click one to run it; the owner and admins can edit it.
7. Open **Tableau drift** to see where the CRM and Tableau disagree about who is in charge: deals owned by someone other than the client's relationship manager, clients with deals that Tableau does not list, managers Tableau names that the CRM does not know, managers changed in the last sync, clients kept by a handover, loans whose balance or maturity differs from Tableau (a balance off by more than $1), and members Tableau lists that the CRM holds as prospects. A loan with a different figure also shows **Differs from Tableau** on its page and on the company's Loans card. Each table has its own **Download CSV**. Managers and admins only.
8. Open **Concentration** for booked balances and open lending pipeline by product family, by industry (NAICS sector) and by collateral type, each with its share of the book. **Set limits** at the top opens Settings, **Concentration limits**, where you (or an admin) type a limit in dollars beside a row and click **Save**, or save an empty amount to remove it; every change is in the audit report with who made it. Where a limit is set, the row shows the limit and how much of it is used, with a **Limit status**: **Over limit** (booked above it), **Over limit with pipeline** (booked plus open lending pipeline above it, which outranks near) or **Near limit** (booked at 80% or more of it). Participations count at our share; renewal deals are left out of the pipeline. Filter by team; each table has its own **Download CSV**. Managers and admins only.

![The Reports page](img/reports-index.png)

![The report builder](img/report-builder.png)

**Tips.**

- In the builder, a date filter can use the operator "is in the period" (this month, last quarter, next 30 days and so on), a date can be grouped by month or quarter, and "Then by" adds a second grouping. Choose the Weighted amount column on Deals for a weighted total. The Referral sources report opens on the last 12 months.
- The Pipeline report's totals equal the pipeline board's for the same filters.
- Pipeline, Forecast, Conversion and goals count product deals only, so a company on the Relationships pipeline is never counted twice. **Relationships** lists each company on a relationship pipeline by stage, with its product deals, their open and weighted totals and the product families they cover.
- Missing required fields lists, for each record type, the open records that lack a required custom field, with the owner and a link. Bankers see only their own records; you see everyone's.
- Conversion also shows why deals were lost, using the member-outcome reasons.
- A private saved report is visible only to its owner and admins.
- Reports hold counts and amounts, never email or message content.

### Dashboards

**Goal.** Put the numbers you check every week on one page.

1. Save the reports you want in the report builder (see above), shared with all staff if your team should open them.
2. Open **Dashboards** under Insights, type a name (for example "SBA desk"), choose a team under **Share with team** (or Only me) and click **Create dashboard**.
3. Under **Add a report**, pick a saved report and how to show it: **Number** (its money total, or its count), **Bars** (its first grouping as a chart, with Show the numbers) or **Table** (its first ten rows). Add up to twelve. **Arrange** on each tile moves it or removes it; **Rename, share or delete** is at the foot.

Everyone sees each tile with their own sight, so a banker on a walled team sees only their team's figures, and a report set to "Me" shows each person their own. A report that was deleted, or that is private to someone else, shows "This report is no longer available." Anyone can share with their own team or a team above it; you can also share with the teams you manage.

## 4. Manage pipelines and stages

**Goal.** Make the pipelines match how the credit union works. Managers and admins change pipelines, stages, stage rules and products (**Settings**, **Products**); every change is in the audit report.

**Steps.**

1. Open **Settings**, then **Pipelines**.
2. Each pipeline lists its stages with probability and the number of open deals. Click **Edit** on a stage to rename it or change its probability. **Up** and **Down** reorder open stages. **Archive** hides a stage.
3. To add a stage, use **Add a stage**: enter the Name and the default probability, then click **Add stage**. Left on its default, **Place after** puts it before the first stage with a higher probability. Probabilities must rise as stages advance: a save that breaks this is refused with a sentence naming the two stages.
4. To start a pipeline, scroll to **New pipeline**, name it, choose its **Kind** and click **Add a pipeline**. A product pipeline starts with Lead, Won and Lost stages; a relationship pipeline (one deal per company, no product, like the seeded **Relationships**) starts with Target, Banking with us and Not now. Stage rules on a relationship pipeline cannot require loan terms or be limited to products.
5. **Rename pipeline** renames it. **Archive pipeline** removes it from boards and pickers; its deals and history stay. **Copy pipeline** starts a new pipeline from this one: name the copy and click **Copy pipeline**. It gets the same stages, probabilities, stuck days, guidance, stage rules, stage tasks and hidden fields; deals and products stay on the original, and rules or tasks limited to some products stay behind too (the notice says how many).
6. **Stage rules.** On a stage, open **Required to enter**, choose a field (amount, expected close, rate, the company's NAICS code, a deal custom field and so on), optionally limit it to some products, and click **Require**. A banker moving a deal forward into or past that stage, or winning it when Won requires it, is told what to fill in ("Before Underwriting, fill in: Expected close, Appraised value."); the deal page shows "Needed for Underwriting" beforehand. **Remove** drops a requirement.
7. **Fields** on a pipeline card hides optional built-in fields from that pipeline's deals: referral source, requested amount (new deal form), loan terms, expected close, primary contact and next step. Values already saved stay, and show in history and CSV exports. A field a stage of the pipeline requires cannot be hidden; the message names the stage. The fold also lists the custom fields limited to that pipeline. Only admins define, rename, reorder or archive custom fields and choice lists, so those settings are not in your menu; you still see custom fields on records and fill them in like everyone else.
8. In a stage's **Edit**, **Stuck after (days)** sets how long a deal there may go without activity, or stay in the stage, before Today, boards and My pipeline flag it Stuck (blank keeps 21 days without activity and 30 in the stage). **Guidance for bankers** shows on the deal page under the stage.
9. **Stage tasks.** On a stage, open **Tasks opened on entering this stage**. Under **Add a task** type the task ("Collect three years of tax returns"), choose its Type, how many business days after entry it is due (0 to 90; weekends and holidays on **Settings**, **Holidays** are skipped), who gets it (the deal owner, or a named person such as your credit analyst) and, optionally, the products it is for, then click **Add task**. Every deal that enters the stage from then on gets the task, once: moving a deal back and forward again adds nothing. Put onboarding checklists on the won stage (Funded, Booked, Opened). **Edit**, **Up**, **Down** and **Archive** change the list; archiving leaves the tasks already opened alone. An unassigned deal's tasks wait with no owner (Tasks, Team, Owner: Unassigned) and pass to whoever is given the deal. Imports and concept intake open none.

![Pipelines settings with stages and open deal counts](img/pipeline-admin.png)

**Tips.**

- The first stage and the Won and Lost stages are built in: you can rename them but not archive or move them.
- **Archive** first says what it affects. A stage or pipeline with open deals shows "3 open deals use this pipeline. Move them first." and no button.
- The three pipelines that the Business Banking Concept files into (Commercial lending, SBA lending, Deposits and treasury) cannot be archived.
- Moving a deal back, losing it and reopening it are never blocked by stage rules, nor are imports and concept intake; a deal that lands short of its stage's requirements is listed in **Reports**, **Missing required fields**.
- A new deal gets a grace period: it is never Stuck while it is younger than its stage's number of days, and moving it to a stage counts as work on it.

## 5. Shared email templates

**Goal.** Give every banker good starting emails.

**Steps.**

1. Open **Settings**, then **Email templates**.
2. Click **Add a template**: enter a Name, Subject and Message, using merge fields such as `{{contact.first_name}}`, `{{company.name}}`, `{{deal.name}}`, `{{deal.amount}}` and `{{banker.name}}`. The page lists every merge field.
3. Click **Add template**. It now appears on every banker's compose page.
4. Use **Edit** to change a template, or **Archive** to remove it from the compose page (it can be restored).

**Tips.**

- A banker cannot change a shared template, only their own on **My email templates**.
- Do not put account, routing or Social Security numbers in a template.

### Call report templates

**Goal.** Give bankers the same headings for every call report.

1. Open **Settings**, then **Call report templates**.
2. Under **Add a template**, enter a Name (for example "Prospect discovery"), choose a **Call type** if the template is for one kind of call (an annual review template sets Review), and type the outline, one heading per line ("Business overview:", "Banking today:", "Needs:", "Next step:").
3. Click **Add template**. Bankers now see it under **Call report template** on Log a call, Log a meeting and After the meeting.
4. Use **Edit** to change it, or **Archive** to take it off the forms (it can be restored).

## 6. Reopen a deal

**Goal.** Put a won or lost deal back in play.

**Steps.**

1. Open the closed deal. Under the summary it says "A manager can reopen this deal" for bankers and shows **Reopen at stage** for you.
2. Choose the open stage and click **Reopen**.
3. The deal is open again with its closed amount and date cleared, and the Changes card records the reopen.

**Tips.**

- A second win of the same referred deal does not add another thank-you task.

### Lost to which lender

Reports, **Conversion**: under Lost reasons, **Lost to another lender, by lender** counts deals lost with "Chose another lender" by the lender the banker named, with "Not recorded" where they named none. Ask your admin to add the lenders you meet most to the **Competing lenders** choice list.

## 7. Coach with activity reports

**Goal.** Have useful one-to-ones from facts.

**Steps.**

1. Open **Reports**, then **Banker activity**.
2. Set the dates and, optionally, one banker, then click **Filter**. The table shows each banker's calls, meetings, emails logged, notes, tasks completed, deals created, deals won, prospects worked and new pipeline. Click a call, meeting, email or note count to see those activities. **Calls and meetings by type** splits each banker's calls and meetings into Prospect, Existing member, Referral source and Review, so you can coach the mix of the calling program, not only the volume; below it, the weekly trend shows the last eight weeks.
3. Compare with the Pipeline and Cycle time reports: where do deals wait, and who has deals needing attention on Today?
4. Click **Download CSV** to keep the numbers for a review.

![The Banker activity report](img/report-activity.png)

**Tips.**

- The report holds counts only, no message content. Emails logged are those the Outlook connection recorded for that banker.
- A banker who has not connected Outlook will show few emails. That is a prompt to help them connect, not a performance finding.

## 8. Approve and review vendors

**Goal.** Keep the list of third parties the team may use current.

**Steps.**

1. Open the company's page, find **Vendor** and click **Mark as a vendor**. Choose its categories, status, a review date and notes.
2. To change a vendor's standing, click **Change status or review date** and choose Approved, On watch or Do not use.
3. Open **Vendors**, tick **Review due** and click **Filter** to list the vendors whose review date has passed.
4. Fourteen days before a vendor's review date (and every day after it passes), the CRM opens one task, "Review vendor <name>", for you or the manager who added the vendor. Moving the review date forward closes it. Do not use vendors get none.
5. The Vendors list and each vendor's page show a 12-month scorecard: engagements, share received within 21 days, average and median turnaround, average fee and cancelled orders. A dash means no data. **Download CSV** on Vendors and Vendor orders exports what the filters show.

**Tips.**

- Do not use stops new orders on deals; orders already placed stay on the record.
- The Vendor categories list is edited under Settings, Choice lists.

## 9. See down your line

**Goal.** Know which work you can see, and why a colleague's differs from yours.

**What you see.** Your home team and every team below it, even a team an admin has walled off. In other teams that are open to yours you see and work deals as a banker does. A walled team that is not below you, or a team blocked from yours, is invisible: its deals, loans, notes and tasks are missing from lists, counts, totals, search, reports and CSV downloads, and its records answer "not found".

**Steps.**

1. Open **Today**. **Team pipeline** and the tiles count only work you can see.
2. On **Reports**, use the **Team** control to narrow a report to one of your teams. **Deals**, **Boards** and search list everything you can see.
3. Reassigning an owner, reassigning another person's task, showing hidden activity and reading every banker's lists work for teams in your line. In a team outside your line you act as a banker.

**Tips.**

- A shared company or contact shows everyone's notes field, but its deals, loans, timeline and tasks show only your sight. Two managers can see different pictures of the same company.
- If a deal you expect is missing, ask an admin which team it is in under **Settings**, **Teams**.

## 10. Set goals and read the forecast

**Goal.** Give bankers and teams targets, and see closed plus forecast against them.

**Steps.**

1. Open **Goals** under Insights. Choose month or quarter, then **Set a target**: pick a banker or team, a metric, the period and the target (dollars for amounts, a count for the rest). Saving again for the same banker, period and metric changes the target. **Remove a target** deletes one. To set many at once, choose **Edit in a grid**: bankers down the side, metrics across, type in any cell and press **Save targets** once. **Copy to next period** fills next month's (or quarter's) empty cells from this one and never overwrites.
2. Ask bankers to set the **Forecast** on each open deal (pipeline, best case, commit or omitted) on the deal's edit form or the board card.
3. Open **Forecast**. The first table shows this month, the next three, this quarter and the next three, and the year: closed won, commit, best case, pipeline, goal, gap to goal and coverage. Pick a period to see it by banker and by team. A chart above the table shows each quarter's closed, commit, best case and pipeline with the goal as a dashed line; **Show the numbers** under any chart gives the same figures as a table.
4. Open **Executive summary** (first under Insights) for one page of this quarter's goal, closed, commit and pipeline, the forecast chart, the top 10 open deals, deals won and lost this month, calls and meetings by week, Tableau totals by feed and the number of stuck deals. Pick a **Period** and a **Team** at the top (or "All teams you can see"). Every tile opens the deals behind it with the same filters. **Print** opens a print layout; print it from the browser and it fits one page.
4. Under **Compare with week of**, choose an earlier Monday to list the deals that are new, won, lost, moved in or out of the period, or changed in amount or category since then.

**Tips.**

- You set goals only for people and teams in your line. Today shows your team's booked amount against its goal.
- Snapshots are saved automatically once a week; the first appears after the first Monday run.

## 11. Find who changed a deal

**Goal.** See every change to an amount or owner across your line's deals, who made it, and who opened a record.

**Steps.**

1. Open **Settings**, **Audit report**. It shows your own line: the teams you manage and the people in them. It opens on **Changes by people**, so system work such as Outlook sync, and CSV downloads, are left out (**Exports only** lists downloads); choose **Everyone, including system** under **Show** to see it.
2. Choose **Field changed**, **Amount** or **Owner**, set the dates and filter. Each row says what was done in plain words (for example "Moved a deal's stage") and shows each changed field as "Amount: $1,200,000.00 → $1,400,000.00", with the person.
3. To see who opened records, choose **Record views** under **Show**. On a company, person or deal page, the **Changes** card has a **Viewed by** tab with the same answer for that one record.
4. **Download CSV** takes the same rows. Downloads are recorded in the audit report.

**Tips.**

- Work and people in teams you do not manage, including a team that is walled off from yours, never appear.
- If your CSV buttons are missing, an admin has turned CSV downloads off for your role.

## 12. Look up companies and find their people

**Goal.** See what Apollo says about a company, add the decision-makers there as contacts, or do this for many companies at once.

**Steps.**

1. Open a company and find **Business profile**. Tick the providers, and **People (Apollo)** to add its decision-makers as contacts, then press **Look up**. People cost up to 10 units of this month's Apollo allowance.
2. The people appear on the company and in Contacts with the pill "Found by Apollo, not yet met". Open one to **Mark as met** after you have spoken, or **Record a business purpose** (10 to 500 characters) for contacting them.
3. For many companies, press **Look up these companies** on the Companies list (it takes the first 50 of what is shown) and tick what to look up. The page shows the units it will use. Press Look up and watch the run page; it stops if a limit is reached.

**Tips.**

- A contact Apollo found cannot be put in a sequence until you mark them met or record a business purpose. The enrolment preview says so.
- If Apollo finds someone already in the CRM with the same work email, that contact shows a Possible match note. Nothing is merged.
- Only managers and admins see these forms.

## 13. Merge two records for the same company or person

**Goal.** Join a duplicate pair into one record without losing the history.

**Steps.**

1. Open **Possible duplicates** from Companies or Contacts. Each row shows the owner, city, deals, people, loans, membership, created date and where it came from.
2. Click **Merge into…** on the record to retire, then pick the record to keep.
3. For each field that differs, choose the value to keep, then click **Merge**. The notice says "was merged into" and offers **Undo merge** for 7 days.

**Tips.**

- You only see counts for deals and loans you can see. If either record carries another team's work you are told an admin has to merge it.
- Undo stops working once something is added to the kept record.

## 14. Referral targets and follow-through

- **Referrals sent.** On **Goals**, set a monthly or quarterly target with the metric **Referrals sent** for a banker or a team. Goals shows the actual against it; the Banker activity report has a **Referrals sent** column that opens the referral deals.
- **Referrals out pipeline.** Deals filters include **Referrals out**. These deals stay out of product pipeline and booked totals.
- **For you.** Bankers can notify you about a note when they log it. It shows under **For you** on your Today and clears when you open it.
- **Promised relationships.** A lending deal can carry the deposits and treasury products the member promised. 90 days after booking the CRM opens one task for the owner if Tableau deposits fall short.

## Share a saved view with a team

1. On Deals, Companies, Contacts, Loans or Tasks, set the filters and sort, then open **Save this view**.
2. Name it, choose a team under **Share with team** (the teams you manage; an admin sees every team) and press **Save view**.
3. Everyone on that team, and on the teams below it, sees the view as a tab. They still see only the rows their own team access allows. Change or stop sharing later from **Rename or delete this view** while on the view.
4. To make it the list your team opens on, open the view and press **Make it North's default** (with your team's name) under **Rename or delete this view**. Anyone on the team who opens the list plainly lands on it; **Standard** still shows the usual list. Press **Stop being North's default** to undo. One view per list can be a team's default; marking another replaces it.
5. Choose its columns first with **Columns** (for example untick Weighted and tick Product and Referral source); the view keeps them, and so does its CSV.

Every settings page you may open is listed, with who may use it, when you click the **Settings** heading in the sidebar.

## On your iPhone

The bottom bar (Today, Deals, Contacts, "+" New, More) works for managers too; More opens with Insights (Reports, Forecast, Goals) first, then the rest; Boards (under Sales) and Teams are further down. Boards show one stage at a time, swiped sideways, and report tables become one labelled card per row. On every list and report, tap the Filters line to open its filters in place. To keep the CRM on your Home Screen, tap Share in Safari, then Add to Home Screen.
