# Getting started

## What the CRM is for

The business banking CRM is where the team keeps every business relationship in one place: the company, the people at it, whether it is a member, the deals in progress, the loans already booked and who referred them. It logs your Outlook email and meetings with those people on their timelines, so you do not copy and paste, and it shows each banker what to do today.

Pick your guide:

- [Banker](banker.md): daily work on deals, contacts, email and prospecting.
- [Manager](manager.md): team pipeline, reassigning, reports and templates.
- [Admin](admin.md): users, choice lists, custom fields, imports and feature switches.
- [Analyst](analyst.md): read-only access, reports and exports.

Setting the CRM up or rolling it out to the team? Start with the [onboarding and setup guide](onboarding.md).

## Signing in

You sign in with your Microsoft work account. There is no separate CRM password. If you are already signed in to Microsoft 365, opening the CRM takes you straight to Today. Otherwise choose **Sign in with Microsoft**. Your session ends after 10 hours, or after 30 minutes with no activity. Sign out from your name at the top right.

If you see "Your account has not been given access to the CRM", ask an admin to assign you a CRM role (see [Admin](admin.md)).

In the demo, the sign-in page lists five sample users instead; pick one. Everything in the demo is fictional, and a dark navy strip at the bottom of every page says so.

![The demo sign-in page listing the five sample users](img/sign-in-picker.png)

## The layout

- **Sidebar.** Today, Tasks, Meetings and Key dates at the top. Then groups: Sales (My pipeline, Deals, Boards, Prospecting lists), Relationships (Companies, Contacts, Loans, Members) and Insights (Reports, Forecast, Goals). Less-used pages are folded under **More**: Referral sources, Activities, Vendors, Events and Team Library. **My email templates** and **My sequences** are in the menu under your name at the top right. Managers and admins also see a Settings group, split into People and access, Sales setup, Outreach and Data, and Insights is open for them. Click a group name to fold or open it. The number beside Tasks is your overdue tasks.
- **Search.** The box at the top searches pages and reports by name, companies, contacts, deals, loans, prospecting lists, vendors, tasks and events; each result shows a line of context (city and relationship manager, title and phone, stage and amount, balance and maturity). Type "forecast" or "key dates" to go straight to that page. Click it to pick one of your own companies, contacts or open deals. Press Enter: when there is only one result you go straight to it, otherwise the results are grouped by type. Search with nothing typed lists the records you opened last; the **New** menu lists them too. When nothing matches, the page offers **New company** and **New contact** filled in with what you typed.
- **Keyboard.** Alt+S jumps to search, Alt+N opens New, Alt+T goes to Today (Control+Option on a Mac).
- **New.** The blue button at the top opens a menu: Deal, Company, Contact, Task, Loan, Referral source. Analysts do not get it.
- **Your name.** The menu at the top right holds your role, a Light, Dark or System theme choice (saved on your account, so it follows you to any browser), your Outlook connection and Sign out.
- **Today.** The home page: your open deals, tasks, deals needing attention, upcoming meetings and key dates.
- **The way back.** The line above a page's title leads back: a deal reads Companies / its company / the deal, so one click returns to the company. Every new-record form has **Cancel** beside the Create button. A page that cannot be found says why that usually happens (archived, merged, another team's record, a mistyped address) and links to its list and to Search; a page your role cannot open says who to ask.

![Today for a banker: tiles, then overdue tasks](img/today-banker.png)

Every company, contact and deal has its own page. The page shows a summary, the timeline of calls, meetings, emails and notes, the people, files, open tasks and a Changes card with who changed what.

## Connecting Outlook

Open your name menu, choose **Outlook connection**, then **Connect Outlook** and approve the Microsoft prompt. Each banker connects their own mailbox once. The CRM then checks your mail and calendar every five minutes (or press **Sync now**).

What the CRM does with your mail, in plain words:

- It logs only email between you and an outside address that exactly matches one contact's email. The email appears on that contact's timeline, and on their company and open deal.
- It never stores mail with no matching contact (unless you turn on the private Not logged list, below), drafts, calendar invitations, mail you categorize "CRM private", addresses or domains you exclude, and anything mentioning an account number, routing number, Social Security number or date of birth.
- It never changes or deletes anything in your mailbox. It sends only when you press Send, and only when your administrator has turned sending on.
- Meetings are logged the same way: only meetings with a known contact. It never stores the invitation text, online-meeting links, private or confidential meetings, or meetings with only credit union attendees.
- It shows skipped mail as counts only (for example "No matching contact: 3"). Subjects and senders of skipped mail are not kept, except on the private Not logged list if you turn it on.
- Your connection, your settings and your skipped mail are visible only to you and to admins. No other banker, manager or analyst can see them. Even admins see only status, never message content.
- You can disconnect at any time. That deletes the saved sign-in and stops logging.

Once logged, an email is visible to staff who can open the contact, company or deal it is linked to, like any other note on the timeline. To keep one out, see "Mark mail private or exclude an address" in the [banker guide](banker.md).

![The Outlook connection page with status, sync and calendar](img/outlook-connection.png)

## Roles

| Role    | Can see                                                       | Can do                                                                                                                                       |
| ------- | ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Banker  | All companies, contacts, deals, loans, tasks and reports.     | Create and edit records, log activity, move and close deals, send email, connect their own Outlook. Takes an unowned deal.                   |
| Manager | Everything a banker sees, plus every banker's activity report and the team pipeline. | Everything a banker does, plus reassign owners, reopen closed deals, manage pipelines and shared email templates, see users and branches.   |
| Admin   | Everything a manager sees, plus the Outlook connection status list. | Everything a manager does, plus users and branches, choice lists, custom fields, imports. Cannot read another banker's mail.                  |
| Analyst | All records, tasks and reports.                               | Read only. Works tasks and builds and saves reports. Cannot create or edit records, send email or connect Outlook.                          |

Roles come from Microsoft Entra (see [Admin](admin.md)); they are not changed inside the CRM.

## Where to get help

- Ask your manager first, then an admin.
- The [onboarding and setup guide](onboarding.md) has your first day, step by step, for each role.
- Each page of the [module documentation](../../README.md) describes what exists today.
- Something looks wrong with Outlook, files or sending: see the status on your Outlook connection page, then tell an admin. Some features are switched on by your administrator and may not be available yet.
