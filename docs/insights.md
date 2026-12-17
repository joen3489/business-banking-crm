# Meeting prep sheet and insights

`/companies/:id/prep` is one phone-first page for a company, or for one meeting at it (`?meeting=<activity id>`). Anyone who can see the company can open it. The code is in `src/http/pages/prep-*.ts` and `src/insights/`; the route is in `src/http/prep-routes.ts`. There is no AI: every talking point is a fixed rule, and each one says why it fired, with the numbers and where they came from.

## The page

Sections, in this order:

1. **Meeting prep**: the meeting (subject, time, who is on it from our side, which contacts) when one is given, the company, its official relationship manager, last contact (the latest call, meeting or email that has happened), the next meeting still to come when one is booked, and member since. Recent activity names each item by its subject, else the first words of its notes.
2. **Talking points**: the flags below, at most five.
3. **Business profile**: a short form of the company's Business profile panel. The CRM's own value comes first; where the CRM has none, a provider's value, each with its source and date ("Apollo, Dec 11, 2026").
4. **Book of business (Tableau)**: the company page's own panel, drawn by the same function, with the same loan wall.
5. **Open deals**: stage, amount, expected close, days in stage and next step.
6. **Recent activity and open tasks**: the last five activities and the company's open tasks.
7. **People**: the company's current contacts with their company and deal roles; the ones on the meeting are marked "At this meeting".
8. **Industry**: Vertical IQ's outlook, profile title and talking points for the company's NAICS code, as the vendor wrote them, with the date. Managers and admins see **Refresh industry**.

Everything is read through the viewer's sight (`docs/teams.md`): a deal, task, activity, loan or walled loan fact that the viewer cannot see is not on the sheet, in the flags or in a count. A `?meeting=` that is not a visible, uncancelled meeting linked to this company answers 404, like a missing one. The meeting's "from our side" is whoever logged it, and the official relationship manager when the RM's own calendar connection holds the meeting. That is one yes or no about one user: no other banker's connection or name is read, and no mailbox is shown.

The sheet is linked from the Prep link on Today (when the meeting has a company; otherwise it still opens the deal or contact), from the company page header and from the deal page header. It has a print stylesheet (`src/http/static/prep.css`): the menus, buttons and forms are left off and each section stays whole, so it prints on one or two pages.

## The rules

The thresholds are one exported constant, `INSIGHT_THRESHOLDS` in `src/insights/rules.ts`. A rule is a small pure function over loaded data that returns nothing or `{ title, why, source }`. The rules run in this fixed priority, and when more than five fire the later ones are left off.

| Priority | Rule | Fires when | Threshold |
| --- | --- | --- | --- |
| 1 | Renewal coming | A loan the viewer may see, or a loan-keyed Tableau row with a date column labelled "maturity", matures from today to 180 days ahead. A Tableau loan that is also a CRM loan counts once, with the CRM date; the source reads "CRM loan record", and when the loan-keyed feed shows another maturity the source adds the feed's date and name, so the sheet never shows two unexplained dates. A Tableau-only loan reads "Tableau loan portfolio, as of <date>" (the feed's own name). | `renewalDays` 180 |
| 2 | Room to grow | Estimated revenue is at least 3 times deposits with us. Estimated revenue is a provider's figure (Apollo, then RelPro) when one was looked up, else the CRM's annual revenue. Deposits are the sum of the Tableau column an admin marked as deposits. With no column marked, or no live row, the rule is skipped. | `roomToGrowRatio` 3 |
| 3 | No treasury products | The company holds something with us (a mapped Tableau column or a booked loan the viewer sees, see [Tableau](tableau.md#product-holdings)) but nothing in the Treasury and cash management family, and no treasury deal is open. It suggests asking how they collect, pay and move money. | family `treasury` |
| 4 | Industry headwinds | Vertical IQ's outlook for the company's NAICS code is declining. It suggests asking about headwinds and reviewing covenants on existing loans. | outlook `declining` |
| 5 | Stalled deal | An open deal has been in its stage for more than 30 days. | `stalledDays` 30 |
| 6 | Loop in the RM | The sheet is for a meeting, the company has an official relationship manager, and that person neither logged the meeting nor has it on their own calendar. | none |
| 7 | Gone quiet | The company has an open deal or an open loan, and the last activity the viewer may see is more than 90 days ago (or there is none). | `quietDays` 90 |
| 8 | No decision-maker known | None of the company's current contacts has the deal role "Decision maker" on a deal the viewer may see, or a title of owner, president, CEO, CFO or controller. | titles in `DECISION_TITLE` |

Each flag shows `Why:` (for example "Estimated revenue $52.0M (Apollo, Dec 11, 2026); deposits with us $14.2M (Tableau commercial book of business, as of Dec 10, 2026). They do about $37.8M of banking elsewhere.") and `Source:`. Money is rounded in the sentence ($52.0M); the figures on the page are exact. "They do about $37.8M of banking elsewhere" is estimated revenue minus deposits with us.

## The deposits column

On a Tableau feed (Settings, Tableau) an admin picks "Deposits column (meeting prep sheet)" among the report's columns. It must be a kept money column; at most one per feed (`tableau_columns.is_deposits`, migration `0045_prep_industry.sql`). The sheet adds that column over the company's live rows of every feed that has one. A loan-keyed row follows the loan wall. Only columns shown on the company page (`show_company`) count, for deposits and for maturity dates alike, and a source date such as "Tableau, Dec 10, 2026" is the date in the configured time zone. A Tableau maturity is ignored when the CRM holds that loan number as a closed loan.

## Industry content (Vertical IQ)

Vertical IQ is asked for a NAICS code and nothing else: no company, no state, no figure. The answer is stored once per NAICS code in `industry_profiles` (outlook `growing`, `stable` or `declining`, the profile title and reference, up to five talking points), with its fetch date and a source record (`enrichment:viq`, one import batch per refresh). Text is capped (points 300 characters, titles 200) and screened by `sensitiveReason`; a point that looks like an account, routing or Social Security number is dropped and counted in the log message. Pages escape it.

- **Refresh industry**: managers and admins, on the prep sheet or the Business profile panel. It uses the company's NAICS code.
- **Weekly runner**: while Vertical IQ is on (or in demo), the server checks every hour for NAICS codes in use on non-archived companies whose content is missing or older than 7 days, and refreshes them one by one, a minute after startup (two seconds in demo). It sends no client data, so it is on by default; `CRM_VIQ_WEEKLY=0` turns it off. It stops at the first rate limit or cap.
- Both obey `CRM_VIQ_MONTHLY_CAP` and the rate-limit pause. Each lookup is a row in `enrichment_lookups` with no company and `{"naics": "..."}` as the fields sent. Content older than `CRM_VIQ_RETAIN_DAYS` is deleted by the daily housekeeping.
- The real adapter is a thin one behind the placeholder map `VIQ_INDUSTRY_MAP` in `src/enrichment/viq-map.ts`. While it is a placeholder, `CRM_VIQ=1` stops the server at startup. The demo uses an in-process fake whose talking points are marked "Sample text, fictional".

A local economy summary by state is not built.

## Where and who on the prep sheet

The header shows the company address as one line that opens `https://maps.apple.com/?q=<address>` (a plain link, no map service call), and each person on the meeting with a tap-to-call phone and tap-to-write email (their primary ones). **Log this meeting** (**Log a meeting** when there is no meeting) opens the After the meeting sheet.

## Relationship summary

`/companies/:id/prep?view=summary` is the whole relationship on at most two letter pages, for a loan committee packet or a manager's review. It opens in the print layout (the menus are left off and a note says how to print; the browser's Print or Save as PDF does the rest, with no PDF library). It leaves out Talking points and Industry and shows: Relationship (manager, team, tier, member since, last contact, next relationship review), Total exposure, Related companies with what the viewer sees of their balances, Holdings and share of basket (each family held, with every value's figure, feed and as-of date written out; families with an open deal; families not yet discussed; open, weighted and won-this-year totals; referrals out to other departments are not product deals and stay out of these totals and the exposure, as everywhere else), Loans, maturities and ticklers, Open deals, Contacts and roles, and the last ten activities with open tasks. A footer line reads "Printed by <name>, on <date and time>". It is read through the viewer's sight like the prep sheet and is logged as a view of the company. It is linked from the prep sheet's header, the company's Relationship review card and the review page.
