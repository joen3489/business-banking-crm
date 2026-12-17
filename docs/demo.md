# Demo mode

Demo mode runs the whole product with no Microsoft tenant, no permissions and no network. Everything it shows is fictional.

## Run it

```
npm run demo
```

This deletes `data/demo.db` (git-ignored), builds a fresh database through the real commands, so the audit log, versions and receipts are genuine, then starts the server on http://localhost:3000 with `CRM_AUTH_MODE=demo` and `NODE_ENV=development`. Seed dates are relative to today, so the demo always looks current.

## Sign in

The sign-in page lists the demo users. Choosing one creates a real session through the usual sessions table and cookie, with the same origin and CSRF checks. Sign out returns to the picker.

| User            | Role    |
| --------------- | ------- |
| Dana Whitlock   | admin   |
| Marcus Oyelaran | manager |
| Priya Nair      | banker  |
| Tom Reyes       | banker  |
| Lena Hofstad    | analyst |
| Renee Calder    | banker  |
| Omar Haddad     | manager |

Every page carries a fixed "Demo: fictional test data" strip.

## Teams

The demo has a team tree (`src/demo/seed-teams.ts`, details in [teams](teams.md)):

| Team             | People      | Note                       |
| ---------------- | ----------- | -------------------------- |
| All teams        | Dana        | Open top team              |
| Business Banking | Marcus      | Open                       |
| Commercial Team  | Priya       | Open to SBA Team           |
| SBA Team         | Tom         | Open to Commercial Team    |
| Portfolio Review | Lena        | Shares with Special Assets |
| Special Assets   | Renee, Omar | Walled                     |

Try it in three steps:

1. Sign in as Priya and open Deals: Tom's deals are there, Special Assets' four deals are not. Open the Cobalt Ridge Machining company page: its deals, loans, tasks and timeline show Business Banking work only. Search and the reports omit Special Assets too. Sign in as Marcus: the same, because Special Assets is not below him.
2. Sign in as Renee: only Special Assets' deals, loan, notes, tasks and the Workout watch list appear on the same shared companies, and Priya's and Tom's work is gone. Sign in as Lena to see both sides through the share link.
3. Sign in as Dana, who sees everything. Open Settings, Teams: untick the wall on Special Assets or change the Portfolio Review link, then sign in as Priya again.

## Deal history

The seed builds deals through the real commands, which stamp them with the moment of seeding. `seedDealHistory` (`src/demo/seed-history.ts`) then moves each deal's creation date, stage entry date and event history back by a repeatable number of days, so days in stage vary from a few days to several weeks and the cycle time report has real durations. It briefly drops and recreates the `deal_events` append-only update guard for that one rewrite.

## What is fictional

- 25 companies and 50 contacts with made-up names; email domains end in `.test`.
- A duplicate pair, "Harborview Marine Supply, LLC" and "Harborview Marine Supply LLC" (one typed by Priya with a deal, one by an admin with a note and a task, each with a Renata Okafor at the same email), for trying Merge into… from Possible duplicates (`src/demo/seed-duplicates.ts`).
- 34 lending deals (four in Special Assets) across every stage of the commercial pipeline (plus two SBA deals), four won and three lost with member-outcome reasons.
- 15 deals on the non-lending pipelines (`src/demo/seed-products.ts`), Priya's and Tom's, across every open stage of Deposits and treasury and Cards and merchant services, three of them won. Amounts carry the product's meaning: an expected balance for deposits, annual fees for treasury and payroll, annual volume for cards and merchant processing. Saltmarsh Seafood Co has four open deals in four families at once: its line of credit, operating deposits, cash management and  a business credit card. A second relationship, "Saltmarsh Seafood treasury and payroll" (Tom), has a payroll services deal added from it, and the company's owner is a decision maker on both relationships. Nine companies have a relationship tier, so Priya's Today has relationships due for a touch; Saltmarsh Seafood Co has a relationship team (Tom, Marcus, Lena) and two others one member each; the Tableau Total deposits and Total loans columns are mapped to the Deposits and Conventional lending families (`src/demo/seed-coverage.ts`).
- Relationship reviews and a dashboard (`src/demo/seed-reviews.ts`): Brindle Creek Bakery's relationship review is due in 20 days, Cobalt Ridge Machining's is six days overdue and two more of Priya's companies are due later; Saltmarsh Seafood Co has a review saved today with a follow-up task. Marcus's shared reports "Open SBA deals by stage" and "Won this quarter by product" sit as bars, with "Open deals by expected close" as a number, on his dashboard "SBA desk", shared with Business Banking.
- 18 loans (one in Special Assets) with maturity and review dates (two not yet linked to a borrower company), 14 memberships, 6 referral sources, open and overdue tasks per banker, logged calls, meetings and notes, and four saved reports.
- Collateral types on every loan except the two not yet linked and the Special Assets one, and on open lending deals with terms. Amberlight Property Partners' real estate loan is a participation sold (our share 60%). Gideon Marsh personally guarantees Cobalt Ridge Machining's and Meridian Point Logistics' loans, and Amberlight (Cobalt's affiliate) gives a limited guaranty of $500,000 on Saltmarsh Seafood Co's loan (`src/demo/seed-exposure.ts`), so Cobalt's Total exposure card shows booked loans, pipeline, a guaranty and a shared guarantor, and the Concentration report has rows in every table. Dana's $13,000,000 limit on commercial real estate is 88% used by booked balances and passed with the pipeline, so its limit status reads Over limit with pipeline.
- Two events, "Chamber of Commerce breakfast" and "Builders' association mixer", with seven "met at" meetings across Commercial, SBA and Special Assets (`src/demo/seed-events.ts`): sign in as Priya and as Renee to see the event page filtered by team. On Scan a business card, "Try a sample card" fills a fictional card.
- Compliance and call quality (`src/demo/seed-compliance.ts`): Wes Tillman at Larkspur Dental Group is marked Do not email; the Competing lenders list adds "Regional Bank A" and "Community Bank B", and the deal lost with "Chose another lender" names Regional Bank A; Marcus's shared call report templates "Prospect discovery", "Annual review call" and "Site visit"; a Review call by Priya on Brindle Creek Bakery; and four ticklers on Priya's loans (annual financials, an overdue insurance certificate, a monthly borrowing base, tax returns).
- Sequences (`src/demo/seed-sequences.ts`, `src/demo/seed-my-sequences.ts`): Marcus's shared "Broker intro, 3 touches", with three brokers Priya enrolled a day ago (one replied, one sent an out-of-office reply, one bounced). Each banker's My sequences has one of their own, built from their own templates: Priya's "Term sheet follow-up, 2 touches", with Yara Benedetti of Amberlight Property Partners enrolled two days ago (step 1 sent, step 2 waiting), and Tom's "Renewal heads-up, 2 touches", with no one enrolled. Sequences send from the banker's own mailbox, one step at a time, only to contacts a banker chose to enroll; nobody Apollo found is enrolled.
- Follow-through (`src/demo/seed-follow-through.ts`): Priya and Tom have starred records; Priya's call on Larkspur Dental Group's term loan told Tom and Marcus (their For you); Kestrel Auto Repair's SBA 7(a) has three document requests, one received, and Gable and Finch Hardware's SBA 504 two; three referrals out (Brindle Creek Bakery to Mortgage, Larkspur to Wealth management, accepted, and Tom's Bluebell Childcare Centers to Insurance, opened); Priya and Tom have Referrals sent goals; Tallgrass Farm Supply's booked equipment loan promised $750,000 in deposits with cash management and payroll, and Wren and Alder Architects' $250,000. After the Tableau sync the build runs the promise check, so Priya has a "Promised deposits not in yet: Tallgrass Farm Supply" task.
- The data is in `src/demo/seed-data.ts`, `src/demo/seed-teams.ts` and `src/demo/seed-data-work.ts`; `src/demo/seed.ts` applies it.

## Demo Microsoft provider

`src/demo/microsoft.ts` exports a provider whose `fetch` answers the token endpoint and the Graph `/me` and mail delta endpoints from the built-in mailboxes in `src/demo/mailboxes.ts`. Nothing leaves the process. "Connect Outlook" connects at once, without leaving the CRM, for the signed-in user's own mailbox, and runs one sync so mail appears on timelines immediately; the normal five-minute sync runs afterwards. Each demo banker's mailbox holds a message with a routing and account number, and messages from fictional senders who are no contact; the sensitive-number filter and matching rules skip them, as in production. The Not logged list stays off until the banker turns it on; turning it on reads the inbox at once, as in production, so the list shows those senders straight away. It stays private to that banker and admins. A banker sees only their own connection.

## Hosted demo

A demo can run on a server for people to try, for example on Railway with the same image (`deploy/Dockerfile`): set `CRM_AUTH_MODE=demo`, `CRM_ALLOW_DEMO=1`, `CRM_DEMO_REBUILD=1`, `LITESTREAM_DISABLED=1` and `CRM_DEMO_ACCESS_CODE`. Each start (each deploy or restart) rebuilds the fictional data, so changes visitors make last until then. Every build syncs the fictional Tableau feeds once, so the Executive summary, Book of business, Drift report and meeting prep talking points have figures straight away. The sign-in page then asks for the access code first and lists the sample users only once it is accepted; the picker carries a ticket good for 10 minutes in place of the code. Five wrong codes from one client within 15 minutes lock that client out for 15 minutes, and fifty from everyone together lock every client out for 15 minutes (429 with `Retry-After`; the code is not compared while locked). Each wrong code is audited as `signIn.event` `demoCodeRefused` with the client address, never the code. Behind Railway's https proxy (`X-Forwarded-Proto: https`) the session cookie is `__Host-crm_session` with `Secure`.

Demo mode refuses to start against a database that holds anyone but demo users (any user without a `demo-oid-` identity), and `CRM_DEMO_REBUILD=1` refuses to delete such a file, so pointing a demo at a real `CRM_DB_PATH` stops the service instead of adding pickable sample users or erasing it. Nothing connects to Microsoft, Tableau or the enrichment services: the built-in fakes answer.

## Refused in production

The server refuses `CRM_AUTH_MODE=demo` when `NODE_ENV=production`, unless `CRM_ALLOW_DEMO=1` is set for a deliberate demo VM. It always refuses to start when `ENTRA_CLIENT_SECRET` is set, so demo mode never runs beside a real tenant.
