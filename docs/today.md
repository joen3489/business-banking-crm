# Today

The home page (`GET /`, `src/http/pages/today.ts`). It is a work queue for bankers, a team view for managers and admins, and a report desk for analysts. Every figure, row and link goes through the viewer's sight (`visibleSql`), so work in a team they cannot see is never counted or listed.

## Sections and who sees them

On a phone (640px or narrower) `phone-pages.css` reorders the blocks: the tiles first, then Next meeting, Overdue, Due today and Prospects, For you and Stuck, then the rest in their desktop order. Wider screens keep the order below.

Sections are registered in `todaySections` (`src/http/pages/panels.ts`). Each entry has a `name` (its block's class, `b-<name>`, which the phone style sheet orders by), the section function and `for`: the audiences it is drawn for. The audience is `analyst` for analysts and otherwise the scope (`mine` or `team`, from `today-scope.ts`). On the team view, entries with a `teamRank` come first, lowest rank first. A new section is added by adding an entry; `today.ts` does not change.

In order, for a banker's own view:

- **Tiles** (`today-sections.ts`): one row of five, each with a one-line definition (`hint`): Overdue tasks, Due today, Open deals, Weighted pipeline, then Booked this quarter against the goal (or this month's when only that exists, or Won this month when there is no booked goal). The goal is the one the Executive summary and Forecast show for the same team and period, and the tile names whose it is. An admin's own view leaves out tiles that read zero.
- **For you** (`today-notices.ts`): notes, calls and meetings a colleague told the viewer about (`activity.notify`, or **Notify a colleague** when logging), not yet opened: "Priya Nair mentioned you on Larkspur Dental Group Term loan", newest first, linked to the record. Opening the note or its record clears the line (`clearNoticesOnView` in `src/http/notices.ts`). Read through the viewer's sight on both the activity and the notice.
- **Starred** (`today-starred.ts`): the viewer's own starred companies, contacts, deals and loans (`favorites`), folded, at most eight. A record that has left the viewer's sight is not listed.
- **Next meeting** (phone only), **Overdue** and **Due today**. A task more than 90 days late shows "Over 90 days overdue", the same words every task list, key date list and loan date uses (`overdueText` in `when.ts`). On a phone each row wraps: the title on the first line, Done at its right, then the due pill and the Snooze choice on a line of their own, so nothing overlaps at 393px.
- **Prospects to contact today** (`prospect-today.ts`): one row per active prospect list of the viewer with entries due today, linking to the list filtered with `?due=today`.
- **Upcoming meetings** once the Outlook calendar has been read; until then one line, "Connect Outlook to see today's meetings here", linking to `/me/outlook`.
- **Stuck** (`today-attention.ts`): the rule is a tip on the heading (no activity in 21 days, over 30 days in one stage, no next step, past expected close; a stage's own `stuck_after_days` replaces both 21 and 30, and a deal younger than that threshold is never stuck; quiet days run from the later of the last activity and the stage move; see [deals](deals.md#stage-rules)). Each row's Stuck pill carries that row's reasons as a tip, and the row has **Log a call** (`?add=log-call`) and **Set next step** (`?add=edit`), which open the deal with that form open. Managers see every visible stuck deal grouped by banker.
- **Closing soon**: open deals expected to close within 14 days that are not stuck.
- **Relationships due for a touch** (`today-touch.ts`): the viewer's companies with a tier whose last call, meeting or email the viewer sees is older than the tier's cadence (set at Settings, Relationship tiers), or that have none; notes and meetings still to come do not count. Longest overdue first, never contacted first of all, at most ten, each with its reason and **Log a call**, and a link to `/companies?due=1&owner=mine`. On the team view a manager sees the companies of the bankers in their own line only, grouped by banker, five each, each heading linking to that banker's list; an admin sees everyone's.
- **This week and this month** (`figureStripSection`): every figure past the fifth tile (won or booked this month, calls and meetings this week) as one compact line.
- **Upcoming this week**, **Key dates** (`key-dates.ts`, ticklers and the viewer's companies' relationship reviews included), **Maturing with no renewal started** (`today-renewals.ts`: loans maturing within the look-ahead window set at Settings, Loan settings, or past maturity, with no renewal deal; your own loans, or the team's on the team view), sequences, the prospecting line (contacted this week, converted this month), overdue vendor reports, and for managers in their own view the team pipeline.

The team view (managers and admins, `?scope=team`, remembered per person) leads with the tiles, **Team pipeline** and **Team key dates** (`today-team.ts`). Open deals, Weighted pipeline and won figures count product deals only; relationship deals have their own card on My pipeline. Team tiles: Open deals, Weighted pipeline, team Booked this quarter, Won this month, Calls this week; the rest go to the strip. In Team key dates the company name links to the company, the loan line to the loan, and the banker's name to `/key-dates?owner=<user id>`, which the Key dates page accepts as a Responsible filter.

An analyst (`today-analyst.ts`) sees **Data quality** (open records missing a required field, linked to that report; possible duplicate companies by name and contacts by email; the last committed import and the last Tableau read), **Saved reports** they may open, and the built-in **Reports** their role may open. Overdue and Due today appear only when the analyst has such tasks.

## Tips

Where a definition is shown as a tip outside the tiles, the page uses `tipText` (`today-attention.ts`), a plain `<span class="tip-text">`.
