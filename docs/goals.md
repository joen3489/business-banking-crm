# Goals and forecast

Targets for bankers and teams, a forecast call on every open deal, and the weekly snapshots that show how the forecast moved.

## Goals

- **Table `goals`.** One target per owner, period, metric and product. The owner is a user or a team (`owner_type`, `owner_id`); `unit_id` is the owner's team, stamped when the goal is set (a user's home team, or the team itself). The period is a month or a quarter, stored by its first day. Metrics: booked amount and new pipeline amount (integer cents), deals won, calls, meetings and referrals sent (counts). A product narrows booked amount, deals won and new pipeline amount; calls and meetings refuse one.
- **Commands.** `goal.set` is an upsert on owner, period, metric and product (a second call changes the target and bumps `version`; any date inside the period names it). Both take `expectedVersion`: `goal.set` over an existing target and `goal.remove` need the version the manager saw, and a stale one answers 409 (a missing one, 400); a first `goal.set` takes none. `goal.remove` deletes a goal. Both are for admins and managers, and a manager can act only on users and teams in their own line (403 otherwise; a goal in a team the manager cannot see is 404). Bankers and analysts read.
- **What counts.** Booked amount and deals won count won deals by `closed_on` (closed amount); new pipeline amount counts deals by creation date (requested amount, else amount); calls and meetings count visible, unhidden activities by day; referrals sent counts visible Referrals out deals by creation date and creator, narrowed by a product to one department. A banker's figures are the deals they own and the activities they logged; a team's include its sub-teams. Everything is read through the viewer's sight.
- **Page `/goals`.** A grid of the chosen period (`?period=month|quarter&start=<date>`): one row per banker or team (and product), one column per metric, each cell "actual of target". Goals in a team the viewer cannot see are not listed. Managers get **Set a target** and **Remove a target**; the set form carries the versions of the targets on screen and the remove choice carries its target's version, so a save or removal over a changed target answers 409. CSV at `/goals.csv` with the same query.

**Goals grid.** `/goals/grid?period=month|quarter&start=<date>` (managers and admins): one row per banker or team in the manager's line, one input per metric (dollars for amounts, a count otherwise). Save posts every filled cell to `goal.saveGrid`, which runs `goal.set` for each cell whose target differs, with the version the page saw, in one transaction: one stale (409) or out-of-line (403) cell undoes the whole save, and a save that changes nothing answers 400. Blank cells are left alone; targets for one product are set from Goals. `goal.copyForward` copies the period's targets in the manager's line to the next period, skipping any already set. Both commands are for admins and managers.

**Progress bars.** Goals cells and the Today booked tiles show a bar (`progressBar`, CSS steps of 5 percent, full past 100) with the percentage written beside it.

## Forecast category

Open deals carry `forecast_category`: `pipeline` (the default), `best_case`, `commit` or `omitted`. A won deal counts as closed, a lost deal counts nowhere. The deal's edit form and the board card's quick form set it: `deal.update` takes an optional `forecastCategory`, and `deal.setForecast` (open deals only) takes just the category. Writers only.

## Forecast report

`/reports/forecast` (controls: Period, Team, Compare with week of). Month buckets (this month and the next three), quarter buckets (this quarter and the next three) and this calendar year. An open deal falls in the bucket holding its expected close; a won deal in the bucket holding its close date. Columns: closed won, commit, best case, pipeline (category `pipeline`, unweighted), weighted pipeline (amount times probability, rounded per deal), goal, gap to goal (goal minus closed won) and coverage (commit, best case and pipeline over what is left of the goal, as "2.5x"; empty with no goal or none left). Omitted deals count nowhere.

Tables: **By period** for the chosen team, titled "By period, goal for <team or banker>". Opened with no team and no owner chosen it shows the viewer's own team, as Today does (a banker opens on Mine, their own goal); "All teams" uses the top team's goal. **By banker** and **By team** for the chosen period (default this quarter). A goal for a bucket is the booked-amount goal (all products) of its kind: a month bucket uses month goals; a quarter or the year uses quarter goals, else the months inside (`periodGoal` in `src/goals/period-goal.ts`, the one rule Today, the Executive summary and the Forecast share). When only some months are covered the period reads "(targets set for 2 of 3 months)". A fourth table appears when a week is chosen, listing the changes since that week's snapshot among deals in the period: new, won, lost, moved in or out (by expected close or by being omitted), amount and category. CSV with `?section=forecast-periods|forecast-bankers|forecast-teams|forecast-changes`.

## Snapshots

`forecast.snapshot` (system actor `system:forecast` only) saves one `deal_snapshots` row per open deal for the week holding `today` (`week_of` is the Monday): amount, stage, probability, forecast category, expected close, owner and the deal's `unit_id`. The daily housekeeping run (`src/forecast/snapshot-runner.ts`, started with the mail runner) calls it when the current week has no rows, so the first run of each week takes the snapshot and later runs change nothing. The comparison reads snapshots joined to deals the viewer sees, so a hidden team's deals never appear.

## Today

A tile row for the viewer: a banker's own booked-amount goals for this month and quarter, and calls and meetings this week against the weekly pace (the period target spread over its weeks); a manager or admin sees the same for their home team. The booked tiles use the same period rule as the Forecast (a quarter falls back to its months), name whose goal it is ("of $3.6M goal for North") and carry the partly-set note. Nothing shows without a matching goal.

## Demo

The demo seed gives open deals a rotation of categories, sets goals for three bankers and two teams, and saves four weeks of snapshots that differ from today's deals.

Code: `src/commands/goals.ts`, `src/commands/forecast-snapshots.ts`, `src/goals/`, `src/reports/forecast*.ts`, `src/http/goal-routes.ts`, `src/http/pages/goals*.ts`. Tests: `test/goals-forecast.test.ts`.
