# End-to-end journeys

`npm run e2e` drives the real pages in headless Chromium, the way the guides describe them. It is not part of `npm run verify`.

## Run it

```
npm run e2e
```

Each journey builds a fresh demo database in a temporary folder (the same build `npm run demo` uses), starts the server on a free port in demo mode, signs in as a sample user and walks the pages. The server, browser and temporary files are removed when the journey ends.

Playwright and Chromium are not project dependencies. They must be installed on the machine so that `require('playwright')` works. When it cannot be loaded, every journey is skipped with the message "Playwright cannot be loaded; install it to run the e2e journeys".

Every journey fails if any page answers 4xx or 5xx, or logs a console or page error. The one exception is the analyst's deliberate refused POST.

## Journeys

| File | Signed in as | What it covers |
| --- | --- | --- |
| `banker-morning.test.ts` | Priya (banker) | Today; a deal; logging a call with a follow-up; adding a task; moving the stage twice; Connect Outlook; mail logged from Outlook on the timeline; a template email sent and shown as "Sent from the CRM"; previewing and confirming a sequence enrollment |
| `banker-files.test.ts` | Priya | Deal files checklist; opening a subfolder; uploading a file; the share link and its timeline note; browsing the Team library |
| `banker-card.test.ts` | Priya | Add a card: the sample card, the review page, the saved contact with its meeting, and the follow-up task; and a card that files its company and scans another, at 393 and 1440 pixels |
| `prospecting.test.ts` | Priya | A new list; adding a company-only entry from Companies through the Bulk actions on ticked rows fold; adding its contact; marking it Converted; creating the deal |
| `lists.test.ts` | Marcus, then Priya, at 1440px | Deals cells at least 100px wide and the usual deals table no wider than its card; ten chosen deal columns scrolling inside the card, not the page; sorting by Amount; Set owner from the Bulk actions on ticked rows fold and its Undo; the Filters fold count; Columns adding Product and removing Owner; saving, renaming and deleting a view; search and Meetings |
| `referral-sources.test.ts` | Priya | The Referral sources list's Last contacted column and Not contacted in filter; a source's page with its timeline, a logged meeting, an added task and Add to a prospect list |
| `vendors.test.ts` | Priya | Adding a vendor to a deal; marking the report received; the vendor list's counts and average turnaround |
| `manager.test.ts` | Marcus (manager) | Reassigning a deal and its Changes line; looking a demo company up at Apollo and accepting a suggested value; boards, a card moved to the next stage and undone; the Pipeline and Banker activity reports; building and saving a shared report; Missing required fields |
| `admin.test.ts` | Dana (admin) | A new product choice; a required, filterable custom field on the new-deal form, the deal list filter and the Missing required fields report; federal holidays; a branch assigned to a user; merging the demo's Harborview Marine Supply duplicate pair from Possible duplicates, then undoing it |
| `admin-import.test.ts` | Dana (admin) | Uploading a CSV on Imports, the dry run, committing it with the confirm step, undoing it, and the pages at 393px |
| `admin-history-import.test.ts` | Dana (admin) | Loading a company, then its notes and calls: a note with a routing number refused on the dry run (no commit offered, the number never shown), the clean file committed, "Imported from HubSpot" and the original date on the company's timeline, and the pages at 393px |
| `after-meeting.test.ts` | Priya on a 393px phone | Today's Log it, the After the meeting sheet with notes, the next-stage tick and a new person, one Save, the "Saved. Follow-up due" line and Undo; the Outlook meeting page, its Add notes and follow-up button and the prep sheet's address, maps link and Log this meeting, with each fact's value right under its label |
| `stage-tasks.test.ts` | Marcus (manager) | Settings, Pipelines: SBA Underwriting's stage tasks, adding one ("Saved.", the fold reopened); moving Kestrel Auto Repair's SBA 7(a) deal into Underwriting opens both tasks for Priya, shown as "Opened task: ..." on the deal's Changes card; the task page says "From: The deal entering Underwriting". `STAGE_TASK_SHOTS=<folder>` keeps screenshots at 1440 and 393 pixels |
| `analyst.test.ts` | Lena (analyst) | Reports readable; no write buttons on a deal; a hand-made POST refused with 403 |
| `dark-mode.test.ts` | Priya, then Marcus | Dark theme repaints, survives another page, a reload and a new sign-in in the same browser |
| `iphone.test.ts` | Priya on an iPhone 17 profile (402 x 874, touch), then Priya and Marcus crawling the main pages | The bottom tab bar and its "+" New menu, a deal, logging a call, the sample card to a saved contact with `tel:` and `mailto:` links, the meeting prep sheet from the Prep link on Today (talking points with a Room to grow flag); no page scrolls sideways, every field is at least 16px, the manifest and touch icon load, and the tab bar never covers the end of a page |
| `tips.test.ts` | Priya at 1440px, then on a 393px touch phone | Hover tips on Today's tiles (including the right-edge tile), on Tab focus and on a My pipeline column heading inside a card, each fully on screen and unclipped; the "?" on a linked tile does not follow the link while the tile still does; tap on a phone; every mark named, wired to one tooltip by `aria-describedby`, never inside a link and never with a `title`. `TIP_SHOTS=<folder>` keeps screenshots |

`e2e/support.ts` holds the harness: `journey` (fresh server and browser per journey), `signInAs` (takes optional browser context options), `IPHONE_17`, `expect` and `openFolded`.
