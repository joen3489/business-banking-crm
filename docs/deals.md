# Pipelines and deals

## Pipelines

`pipelines` and `pipeline_stages` are data. Each stage has a name, an order, a default probability (basis points) and a kind: `open`, `won` or `lost`. The first stage and every won or lost stage are built in: they can be renamed but not archived, and won and lost stay last.

Commands (managers and admins):

- `pipeline.addStage`: after a chosen open stage, or after the last open stage. The stage is open, and its key is made once from its name. The default probability is 50% unless given.
- `pipeline.updateStage` (versioned): name and default probability. A won or lost stage's probability is fixed.
- `pipeline.moveStage` (versioned): one place up or down among open stages; the first stage stays first.
- `pipeline.archiveStage` (versioned): refused for built-in stages and, with 409 and a count, for a stage any open deal sits on.
- `pipeline.unarchiveStage` (versioned, managers): brings an archived stage back in its old position; refused with 409 when the stage is not archived or its pipeline is.
- `pipeline.create` (name; managers): a new pipeline starts with built-in Lead, Won and Lost stages. `pipeline.rename` (versioned). `pipeline.archive` (versioned): refused with 409 and a count while open deals are in it, and for the pipelines concept intake files into.

`/admin/pipelines` (managers) lists each pipeline's stages with these forms and the number of open deals per stage. A folded "Archived stages" list under each pipeline has an Unarchive button per stage.

## Deals

A deal belongs to a company and a pipeline and sits on one of that pipeline's stages. Status, `closed_on` and `lost_reason` change together.

Commands (admins, managers and bankers unless noted):

- `deal.create` (also takes the loan terms and next step below): starts at the pipeline's first stage with that stage's probability. The name defaults to "<company> <product>", the owner to the actor (send a null owner for Unassigned), `amount_cents` to the requested amount, origin `manual`. Writes a `created` event. The deal takes its owner's team, so the owner must be on a team the creator sees (404 otherwise, from the gateway's outcome check).
- `deal.update` (versioned): name, product, expected close, primary contact, referral source and date, amount, loan terms and next step. `deal.create` and `deal.update` with a referral source set the company's first referral source when it has none (`adoptFirstReferral` in `src/commands/referrals.ts`, also used by `deal.setReferral` and concept intake); the company change is audited with the deal. An amount change writes an `amount` event and is refused on a closed deal.
- `deal.setOwner` (versioned): managers assign anyone or clear the owner; a banker can only take an unowned deal. A manager acts as a banker on a deal outside their own line of teams (403). Giving the deal to someone moves it to their team, and its tasks, notes and folder follow; clearing the owner keeps the team. The deal then disappears for a giver who cannot see the new team. Writes an `owner` event.
- `deal.move` (versioned): to any unarchived open stage of the deal's own pipeline; resets the stage entry time and probability. Writes a `stage` event.
- `deal.win` (versioned): moves to the pipeline's won stage with a closed amount (default the deal amount) and closed date (default today).
- `deal.lose` (versioned): moves to the lost stage with a reason from the lost-reason choice list (see configuration) and optional detail.
- `deal.reopen` (managers within their own line, versioned): back to a chosen open stage, clearing the closed fields. Writes a `reopened` event.

`recordDealEvent(db, event)` in `src/commands/deal-support.ts` (also exported from `deals.ts`) appends a `deal_events` row from inside any command, snapshotting the deal's status, amount and owner. `human` is 0 when the actor id starts with `system:` or `import:`.

## Loan terms and next step

A deal carries `rate_bps` (0 to 3000, entered as a percent), `term_months` and `amortization_months` (1 to 480), `purpose`, `collateral`, `property_address`, `next_step` and `next_step_on` (an ISO date). All are optional and versioned with the deal. `deal.create` and `deal.update` take them (`src/commands/deal-terms.ts`); on update a field left out keeps its value and a null clears it. The new-deal and edit forms show them under "Loan terms", with the next step and its date above. The deal summary shows the next step first (an open deal's date in the past reads "overdue") and a terms block after the amounts. The deal import reads the optional columns Interest rate, Term (months), Amortization (months), Purpose, Collateral, Property address, Next step and Next step date. The report builder's Deals object lists them as columns.

## Pages

- `/deals`: the deal name (with its company underneath only when the name does not already say it), stage (with days in stage), amount, owner, expected close, weighted amount (with the stage probability as a small second line) and next task (the next open task with its due date, else the deal's own next step, with the last activity date underneath); Status is a column only when the status filter is All, and a "Show loan terms" filter adds rate, term, next step and its date. The name column is at least 16rem and no column is under 8rem. A totals row gives the count, amount and weighted amount of every matching deal. Headers are links (`?sort=<key>&dir=asc|desc`) that keep the filters; keys are name, stage, amount, owner, close, weighted, next and status, the default is close (soonest first, no date last), and any other key falls back to the default. filters for search, pipeline, stage, owner (mine, unassigned, or a person), status (open by default), days in stage at least N, no activity for N days, expected close this month or quarter (`close=month|quarter`) and Needs attention (the same reasons as Today); bankers open on Mine, other roles on everyone, and the owner chosen with the filter form on `/deals`, `/boards`, `/loans` and `/key-dates` is remembered per list (the form sends `remember=1`; `user.setListOwner` saves it in `user_preferences`), while a link with `owner=` in it applies to that view only; the filters sit behind a "Filters · N on" line, open on a wide screen while none is set and folded once one is, and the stage filter groups stages under their pipeline; managers and admins get a checkbox on each row and "Set owner" (see [directory](directory.md)); on a phone a deal is two lines (name and stage, then amount, close date and next step) and lists page at 25 rows; `/deals.csv` downloads the same rows plus every loan-terms column and probability, weighted amount, days in stage and last activity as small lines under the stage and the next task, next task and next task due.
- `/deals/new` (`?companyId=` preselects the company): a two-column form; required fields say "(required)" in their label, the loan terms sit in a folded "Loan terms (optional)" that opens again when the form comes back with a problem.
- `/deals/:id`: a sticky action bar under the title (`dealBar` in `deal-forms.ts`), a section bar of anchor links with counts, a summary of six fields (amount, stage "N of M", expected close, next step with its date, primary contact, owner) with a "Needed: ..." line for required custom fields still empty and an "All details" fold holding the company, referral source, concept links, team, pipeline, product, requested amount, probability, weighted amount and the loan terms; then open tasks, the timeline, people, loans, files, sequences, referral source, vendors and the Changes card, in that order, with Files, Sequences, Vendors and Changes folded when empty (and on a phone); details and owner on the side. On an open deal the bar shows the stage meter and a primary "Next stage ›" button (spoken as "Move to <stage>"; one click, posts `deal.move` with the next open stage and returns with "Moved to <stage>"), Log a call and Add task (they open the timeline's or task panel's folded form through `?add=`), Email when sending is on, Prep, and a "More" fold with Win and Lose (links), each opening `GET /deals/:id/win` or `/lose`: a confirmation page with the closed amount (prefilled, editable) and close date (today), or the lost reason, detail and date, whose own form posts the command. A win returns to the deal with "Saved. Deal won." and, unless the product is deposits or treasury management, an **Add the booked loan** link to `/loans/new?dealId=`. Nothing closes on the first click. "More" also holds an "Other stage" select that starts on the current stage. The last open stage has no "Next stage" button. A won or lost deal shows its outcome and, for managers, a Reopen form under More. On a phone the bar is one compact row that scrolls sideways. Board cards link to the same Win and Lose pages and return to the board. People, open tasks and referral source with nothing in them show as a one-line row with the add action folded beside it.
- The company page has a Deals panel, open deals first, with a New deal link.

## Boards

`/boards` redirects to the first unarchived pipeline; `/boards/:pipelineKey` shows it, with a tab per pipeline. Each unarchived open stage is a column whose header gives the deal count, total amount and weighted total, counted over the deals the viewer can see. Six columns share a 1440px window; the track scrolls sideways past that.

A card is compact: the deal name (linked; the company shows on hover), amount, owner initials or "Unassigned", expected close (with "Past due" once past), a "Stuck" flag and the next step on one line (amber once its date has passed; the date is in the hover text). Stuck is the Today rule (`classifyDeal` in `today-deals.ts`): no activity for 21 days, more than 30 days in the stage, no next step, or a passed close date; the hover text gives the reasons. Writers get two buttons, "‹ Back" and "Next stage ›" (each omitted at the first and last open stage), and a "More" fold at the card's top right holding an "Other stage" select with Move, the forecast select with Set, and Win and Lose, which open the confirmation pages. A "Compact" link above the columns (`compact=1`, kept by filters and moves) hides the next step. Won and lost counts for the last 30 days (amount, link to `/deals?status=won&pipelineId=` or `status=lost`) sit on one line above the columns.

Filters (GET): owner (mine, unassigned or a person), product, and expected close this month or quarter. Counts read "1 deal" and "2 deals".

Every board move posts to `/deals/:id/move` (`deal.move`, with the card's `expectedVersion`) with `returnTo` set to the board's own URL including its query, and the move redirects back there. `returnTo` must be `/boards` or a path starting `/boards/` or `/boards?`, with no `//`, `..`, backslash or control character; anything else sends the user to `/boards`. When the form also sends `fromStageId`, the redirect adds `moved` (deal id), `from` (the stage it left) and `mv` (the version after the move). For that one page view the board shows "Moved <deal> to <stage> · Undo". Undo posts `deal.move` back to `from` with `mv` as the expected version, so a deal that anyone changed since is refused with a version conflict; the move and the undo each write a stage event and an audit entry. After an undo the board says "Moved <deal> back to <stage>" (`undone`). The line names only a deal the viewer can see. Cards and filters never carry these marks forward. Analysts see no buttons.

On a phone each stage is one column, swiped with scroll snap. Every control on the board is at least 32px high.

## My pipeline

`/pipeline` is the page a banker prints for a pipeline review. Every role can open it; it is in the sidebar under Sales, above Deals. A banker (or analyst) sees their own open deals, whatever `owner` the address carries. A manager or admin opens on their own deals and has a picker: **Team** (`?owner=team`, every open deal they see, with an Owner column) or one person they see (`?owner=<user id>`). A person outside the viewer's teams answers 404, the same as an id that does not exist. The manager's Today links **Prepare for 1:1** per banker to `/pipeline?owner=<id>`, in the Stuck groups and the Team pipeline table.

- **Open deals by stage**, in pipeline then stage order, soonest expected close first. Each row: deal, company, amount, expected close, next step, last touch (the date of the latest visible, unhidden activity linked to the deal, else "None yet"), days in stage, and a **Stuck** flag with its reasons, using the Today page's stuck rule (`classifyDeal` in `src/http/pages/today-deals.ts`). With more than one pipeline in use a stage reads "Pipeline: Stage".
- **Totals.** A line under each stage and a Grand total card give count, amount and weighted amount (each deal's amount times its stage probability, rounded per deal as the board does); tiles at the top show the same in short dollars.
- **Changed since last week.** Compares the viewer's deals with the newest weekly forecast snapshot before this week (see [goals](goals.md)) and lists New, Moved stage, Amount changed, Won, Lost and Close date slipped. A deal absent from the snapshot is New if open; a closed one counts only if it closed since that week. With no snapshot the card says so.
- **Print.** `src/http/static/pipeline-page.css` sets letter paper, hides the navigation, filters and tiles, and shrinks the tables so a normal pipeline prints on one or two pages.

Days in stage is `deals.stage_entered_at` (set by every stage change) counted on the local calendar date. The demo moves each deal's creation, stage entry and event history into the past (`src/demo/seed-history.ts`), so days in stage vary and a few deals pass the stuck threshold.

Code: `src/http/pages/my-pipeline*.ts`, `src/http/my-pipeline-routes.ts`. Tests: `test/my-pipeline.test.ts`, `test/report-mine.test.ts`, `test/whole-dollars.test.ts`.

## Deal contacts

`deal_contacts` links a deal, a contact and a role from the deal roles choice list (see [configuration](configuration.md)); a contact may hold several roles on one deal.

- `dealContact.add` (writers): the contact must exist and not be archived; an exact duplicate is refused with 409. `makePrimary` also makes them the deal's primary contact.
- `dealContact.remove` (writers): removes one role. Removing the primary contact's last role clears `primary_contact_id`, with its own audit entry for the deal.
- `deal.setPrimaryContact` (writers, versioned on the deal): the contact must already be on the deal; with `addIfMissing` they are added as decision maker.

The deal page opens with "People on this deal": contacts grouped with role pills, the primary marked, their primary email and phone, remove buttons, a make-primary button, the add form and a link to create a contact for the company. The contact page has a Deals panel listing deals they are on (with roles) or are primary on, open first. Routes: `POST /deals/:id/contacts`, `/deals/:id/contacts/remove`, `/deals/:id/primary-contact`.

## Teams

A deal carries the `unit_id` of its owner's team (see [teams](teams.md)). Everyone sees only the deals of teams they see: `/deals`, its CSV and totals, boards and their won and lost summaries, the deal history, the Deals panels on company and contact pages, and the follow-ups offered when logging on a deal all read through `visibleSql`. A deal in another team answers 404 on its page and in every command, exactly like a missing one, and its name, amount and id appear nowhere. The deal summary shows the deal's Team. The owner select on the new deal form lists only people on teams the creator sees; the owner form on a deal appears only to managers whose line includes the deal's team. `test/sight-deals.test.ts` crawls these pages as North viewers while East works and expects identical bytes.
