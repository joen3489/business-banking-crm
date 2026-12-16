# Demo script: 15 minutes for leadership

A walk-through of the CRM in demo mode. Every click below was checked against the demo build. Everything on screen is fictional.

## Before you start

1. From the repository folder, run `npm run demo`. It rebuilds the demo database and starts the server on http://localhost:3000. Wait for "CRM listening".
2. Open http://localhost:3000 in a browser window at 1280 pixels wide or more, and zoom to 100 percent.
3. Have this script open on a second screen. Sign-in uses the sample-user picker: Priya Nair (banker), Marcus Oyelaran (manager), Dana Whitlock (admin), Tom Reyes (banker), Lena Hofstad (analyst).
4. The demo keeps changes only until you restart it. To **reset the demo**, press Ctrl+C in the terminal and run `npm run demo` again. Do this before every showing.

Timing: about 15 minutes. Parts 1 to 8 are about 12 minutes; the rest is the close and questions.

## 1. The problem (0:00 to 1:30)

Screen: the sign-in picker.

![The demo sign-in page](img/sign-in-picker.png)

Say: "The business banking team is the first B2B sales group the credit union has had, and it has no CRM. Deals live in spreadsheets and inboxes. Nobody can see the pipeline, referral sources are remembered rather than recorded, and loan reviews and maturities are tracked by hand. This is the CRM we would give them. Everything you see is fictional test data. It signs in with Microsoft, so there are no new passwords."

Click: **Priya Nair banker**.

## 2. Today (1:30 to 3:30)

Screen: Today as a banker.

![Today for a banker](img/today-banker.png)

Say and do:

1. "This is Priya's morning. The tiles are her open deals, weighted pipeline and overdue work." Point at the tiles.
2. Scroll to **Overdue**. "Each task has a Done button and a Snooze. Here is one the system created for her: 'Thank Okafor and Lindqvist CPAs for referring Tallgrass Farm Supply'. When a deal that a CPA referred is won, the CRM reminds the banker to thank them."
3. Scroll to **Stuck** and **Closing soon**. "Stuck means no activity in three weeks, no next step or a missed close date. Closing soon is on track. Nobody has to hunt for either."
4. Point at **Key dates** at the bottom: "Loan reviews, maturities and membership anniversaries."

## 3. A deal from start to finish (3:30 to 6:30)

Click **Deals** in the sidebar, then **Foxglove Landscaping Conventional line of credit**.

Say: "A deal belongs to a company and sits in a pipeline stage. This one is brand new, in Lead."

1. Click **Add a person**. In Contact type **Beth Lindqvist**, choose Role **Outside CPA**, click **Add person**. "The CPA is on the deal, and people can hold roles such as borrower, guarantor or broker."
2. Click **Log a call**. Subject "Intro call", Direction Outbound, Outcome Connected, Minutes 15, Notes "Wants a line for seasonal inventory". Under Follow up choose **Next week**. Click **Log call**. "The call is on the timeline, and a follow-up task now exists."
3. Click **Move to Discovery**, then **Move to Application**. "One click per stage. The probability and weighted amount update."
4. Click **Win**. "One click to win; the closed amount and date default." Point at "Won on" and the **Book a loan** link in Loans. "From here the banker books the loan against the deal."
5. Point at the **Changes** card. "Everything is recorded: who changed what and when."

If asked about losing a deal: "The Lose button asks for a reason. The reasons describe what the member did, such as 'Chose another lender'. Credit decisions are never recorded here; they stay in the loan system."

## 4. Mail logged automatically, and what is skipped (6:30 to 8:00)

Click your name at the top right, then **Outlook connection**, then **Connect Outlook**. (In production this is a Microsoft consent screen; the demo connects at once.)

Say: "Each banker connects their own mailbox once. There is no tenant-wide access. From now on, email with people who are contacts is logged on their timelines."

1. Scroll to the **Left out in the last 14 days** table. "This is what the CRM refused to keep: a message mentioning an account and routing number, a sender who is not a contact, a private meeting, and an internal-only meeting. It shows counts only. Nothing about those messages is stored."
2. Scroll to **What is logged**. "No account, routing or Social Security numbers, no drafts, nothing categorized 'CRM private', and the CRM never changes your mailbox. A banker can also exclude an address or domain here."
3. Say: "This connection is visible only to Priya and admins. Not to managers, not to other bankers." (Optional: sign in as Tom and open **Outlook connection**; it shows Tom's own not-connected state.)

Click **Deals**, then **Cobalt Ridge Machining Equipment**. Scroll the timeline. "Gideon's email appears with 'Logged from Outlook'. Nobody typed it in."

## 5. OneDrive files and the checklist (8:00 to 9:00)

Screen: the Cobalt Ridge deal, **Files** section.

![The Files section with its checklist](img/deal-files.png)

Say: "Each deal has a OneDrive folder. The CRM keeps only the link and never copies a file. The checklist shows which document groups have something in them: Financials, Tax returns, Legal, Collateral, Correspondence. Collateral is Missing, so the banker knows what to chase." Click **Financials** to show files in the subfolder, then the browser's back button.

Optional (privacy): sign out, sign in as **Tom Reyes**, open the same deal. "Tom is a banker and sees the deal, but the folder is in Priya's OneDrive. The CRM reads files with each person's own sign-in, so Tom sees only a prompt to connect Outlook, and nothing from Priya's folder." Then sign back in as Priya.

## 6. Calendar meetings (9:00 to 10:00)

Click **Today**. Scroll to **Upcoming meetings**.

![Upcoming meetings on Today with Prep links](img/today-meetings.png)

Say: "Meetings with known contacts come from the calendar, not from typing. Only the contact's meetings; private ones are skipped." Click **Prep** on "Equipment financing review". "Prep opens the meeting prep sheet: the talking points, each with the numbers behind it, the business profile, the Tableau figures, open deals, recent activity, the people and the industry outlook, on one phone-sized page." For Meridian Point Logistics, a manager first presses Look up and Refresh industry on the company page and an admin runs Sync now on the Commercial book of business feed, so the Room to grow and Industry headwinds flags show.

If the "Site visit" meeting reads Cancelled: "That one was cancelled in Outlook, and the CRM picked it up at the next sync." This happens within about five minutes of connecting and is expected.

## 7. Email with a template and a OneDrive link (10:00 to 11:30)

On the Cobalt Ridge deal, click **Email** at the top right.

1. Under **Template** choose **Document request** and click **Apply template**. "The subject and message are filled in with the contact's name, the deal and the amount."
2. Under **OneDrive file** choose a file and click **Insert OneDrive link**. "A link to the document, no attachment, no copy."
3. Click **Send**. "It is sent from Priya's own mailbox. The CRM only sends to contacts, and refuses account or routing numbers." Back on the deal, point at the new line in the timeline: "Sent from the CRM".

## 8. Prospecting (11:30 to 12:30)

Click **Prospecting**, then **Brokers to reach this quarter**.

![A prospect list filtered to not contacted in 30 days](img/prospect-not-contacted.png)

Say: "Bankers keep lists of people they want to reach, with a status and a follow-up date." Under **Not contacted in** choose **30 days** and click **Filter**. "Four brokers have gone quiet, including one never contacted. The CRM works this out from the logged calls, meetings and emails."

## 9. Admin adds a field and a choice, no developer (12:30 to 14:00)

Click your name, **Sign out**. Choose **Dana Whitlock admin**.

1. Click **Settings** in the sidebar to unfold it, then **Custom fields**. In **Companies** click **Add a field**. Label **Fiscal year end**, Kind **Date**, click **Add field**. "A new field, in under a minute."
2. Click **Companies**, then **Cobalt Ridge Machining**. Point at **More details**, **Fiscal year end**. "It is already on every company."
3. Click **Settings**, **Products**. Open **Add a product**, type **Equipment leasing**, family **Conventional lending**, pipeline **Commercial lending**, click **Add product**. "A new product, in the right family and pipeline."
4. Click **New**, then **Deal**. Open the **Product** list: "Equipment leasing" is there. "No developer and no release."

Say: "Roles are not managed here. They come from Microsoft groups the credit union already runs."

## 10. Reports (14:00 to 15:00)

Sign out and sign in as **Marcus Oyelaran manager**.

1. On **Today**, point at **Team pipeline**: "Each banker's open deals and weighted pipeline."
2. Click **Reports**, then **Pipeline**. "By stage, matching the board."
3. Click **Reports**, then **Banker activity**.

![The Banker activity report](img/report-activity.png)

Say: "Calls, meetings, emails logged, deals won. Counts only, never message content." Then **Reports**, **New report**: "Any question can be built from the report builder and saved for the team, with CSV export."

## Close: demo versus production

Say: "What you saw runs entirely on fictional data and a built-in stand-in for Microsoft. In production it signs in with Microsoft Entra, with multi-factor authentication under the credit union's policy. Mail, calendar, files and sending are each switched on by IT only after security approves that permission. The pilot starts on fictional data. Real member data waits for vendor and security review. The step-by-step plan, owners and decisions are in the [implementation plan](../implementation-plan.md)."

Ask for: a decision on the pilot group, the Entra role groups and the security review of the four Microsoft permissions.

## If something is off

- **A page looks wrong or empty.** Reload. If a mail or meeting section is empty, open **Outlook connection** and click **Sync now**.
- **You cannot find the sample user.** Click your name, **Sign out**, and choose again.
- **You changed something and want a clean start.** Press Ctrl+C and run `npm run demo` again. It rebuilds in a few seconds and wipes all changes.
- **The server is not running.** Run `npm run demo` from the repository folder.
- **The projector or network fails.** The screenshots in this folder show each step; walk the story from those and offer a live demo afterwards.
- **A step does not do what this script says.** Move on and say "we will follow up". Do not improvise credit or compliance claims.
