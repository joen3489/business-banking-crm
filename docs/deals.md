# Pipelines and deals

## Pipelines

`pipelines` and `pipeline_stages` are data. Each stage has a name, an order, a default probability (basis points) and a kind: `open`, `won` or `lost`. The first stage and every won or lost stage are built in: they can be renamed but not archived, and won and lost stay last.

Commands (managers and admins):

- `pipeline.addStage`: after a chosen open stage, or after the last open stage. The stage is open, and its key is made once from its name. The default probability is 50% unless given.
- `pipeline.updateStage` (versioned): name and default probability. A won or lost stage's probability is fixed.
- `pipeline.moveStage` (versioned): one place up or down among open stages; the first stage stays first.
- `pipeline.archiveStage` (versioned): refused for built-in stages and, with 409 and a count, for a stage any open deal sits on.

`/admin/pipelines` (managers) lists each pipeline's stages with these forms and the number of open deals per stage.

## Deals

A deal belongs to a company and a pipeline and sits on one of that pipeline's stages. Status, `closed_on` and `lost_reason` change together.

Commands (admins, managers and bankers unless noted):

- `deal.create`: starts at the pipeline's first stage with that stage's probability. The name defaults to "<company> <product>", the owner to the actor (send a null owner for Unassigned), `amount_cents` to the requested amount, origin `manual`. Writes a `created` event.
- `deal.update` (versioned): name, product, expected close, primary contact, referral source and date, amount. An amount change writes an `amount` event and is refused on a closed deal.
- `deal.setOwner` (versioned): managers assign anyone or clear the owner; a banker can only take an unowned deal. Writes an `owner` event.
- `deal.move` (versioned): to any unarchived open stage of the deal's own pipeline; resets the stage entry time and probability. Writes a `stage` event.
- `deal.win` (versioned): moves to the pipeline's won stage with a closed amount (default the deal amount) and closed date (default today).
- `deal.lose` (versioned): moves to the lost stage with a reason from the lost-reason vocabulary and optional detail.
- `deal.reopen` (managers, versioned): back to a chosen open stage, clearing the closed fields. Writes a `reopened` event.

`recordDealEvent(db, event)` in `src/commands/deal-support.ts` (also exported from `deals.ts`) appends a `deal_events` row from inside any command, snapshotting the deal's status, amount and owner. `human` is 0 when the actor id starts with `system:` or `import:`.

## Pages

- `/deals`: name, company, stage, amount, owner, expected close and status; filters for search, pipeline, stage, owner (mine, unassigned, or a person) and status (open by default); a totals row; `/deals.csv` downloads the same rows.
- `/deals/new` (`?companyId=` preselects the company).
- `/deals/:id`: summary with "stage N of M", amount, requested, probability, weighted amount, links to the company, contact and referral source, and the concept room and memo when set; move, win, lose and (managers) reopen actions; history in words; every registered deal panel; details and owner on the side.
- The company page has a Deals panel, open deals first, with a New deal link.
