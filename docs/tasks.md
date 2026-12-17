# Tasks and Today

A task has an owner, a title, a type, a priority, an optional due date and notes, and may link to one company, contact, deal, loan and referral source. Status is `open`, `done` or `cancelled`; `completed_at` is set exactly when a task is not open (cancelling stamps it too). Tasks the system opens carry a `system_key`. A task usually has an owner; a stage task opened on an unassigned deal (see [deals](deals.md#stage-tasks)) has none until someone takes it or the deal gets an owner, who then holds it.

## Commands

Every staff role may call every task command; the handler decides on the task. A task with no owner may be changed, finished, snoozed or cancelled by any banker or manager who can see it (not analysts).

| Command | Who | What |
| --- | --- | --- |
| `task.create` | all staff, analysts included | `title`, `type` (default other), `priority` (default normal), `ownerId` (default the actor; disabled users refused), `dueOn`, `notes`, and any of `companyId`, `contactId`, `dealId`, `loanId`, `referralSourceId`. A deal also fills its company when none is given; a loan fills its borrower. |
| `task.update` | owner, creator, managers | Versioned. Open tasks only: title, type, priority, due date, notes. |
| `task.complete` | owner, creator, managers | Versioned. With `logActivity`, a call, email or follow-up task that links a record also inserts a note (`insertActivity`) on the same records with the task title and notes. Analysts cannot log activity; other types or unlinked tasks are refused. |
| `task.snooze` | owner, creator, managers | Versioned. `until` is `tomorrow` or `next_week`; the due date moves to that business day (a weekend lands on Monday). Open tasks only. |
| `task.cancel`, `task.reopen` | owner, creator, managers | Versioned. Cancel needs an open task; reopen a done or cancelled one. |
| `task.reassign` | managers, or the owner handing over their own task | Versioned. Open tasks only, to an active user. A task with no owner: a banker takes it for themselves (to anyone else, 403); a manager assigns it to anyone who can see it. |

## Pages

- `GET /tasks`: tabs Mine (default), Team, Created by me and Done (completed in the last 30 days, your own unless another owner is chosen); filters for type, priority and owner (Owner: Unassigned lists the tasks with no owner). Open tabs group tasks as Overdue, Today, This week (next 7 days), Later and No date. A Done button completes a task in one click for those who may. `GET /tasks.csv` downloads the same filtered list.
- `GET /tasks/new`: the create form; `?companyId=&contactId=&dealId=&loanId=` preselect links.
- `GET /tasks/:id`: details, links named by kind ("Deal: …", "Company: …", joined with " · "), and edit, complete (with a log-as-note checkbox where allowed), cancel, reassign and reopen for those who may. An open task past its due date carries an overdue pill beside its status. Under the title an action bar holds **Log a call** (the call form of the task's deal, else its contact, loan, company or referral source: `<record>?add=log-call&returnTo=<task>#log-call`), **Email** (the compose page of the person below, else the deal or company, with `returnTo` the task) for writers, and the Today Snooze control (`snoozeForm`) for those who may manage the task. A side card **Who to contact** (`task-contact.ts`) shows the task's contact, else its deal's primary contact, with title, phone (`tel:`) and email (`mailto:`); archived or merged people are never shown, and a deal the viewer cannot see gives no person. **From:** (`task-origin.ts`) links where the task came from when that is recorded: the prospect list whose entry it follows up (only a list the viewer can see), the vendor review that opened it, or the deal whose stage move opened it ("The deal entering Application"). A banker sees **Take this task** in place of Reassign on a task with no owner.
- `POST /tasks` and `POST /tasks/:id/{update,complete,snooze,cancel,reopen,reassign}`. Done returns to the page it was clicked on, or to that page's `returnTo` when it was opened with a safe one (`pageReturnTo` in `src/http/return-to.ts`), which then says "Task marked done."; from Today it adds `?done=<task>`, and for that one view Today shows "Done: <title>" with an Undo form (`reopen`). Snooze returns to its page with "Task snoozed.". Reopen returns to the page it was posted from. A task created from `/tasks/new?…&returnTo=<page>` returns to that page with "Task added.".
- Returning: a call logged or an email sent from a form opened with `returnTo` (as the task page's buttons do) goes back to that page with "Saved.".
- Every role may read every task its team can see (see Teams below).

## Panels

An "Open tasks" panel with a quick-add form sits before the timeline on company, contact, deal, loan and referral source pages (`task-panels.ts`). Adding a task from a panel returns to the page with "Task added.". The panel's Related to column leaves out the record the panel is on, the Priority column appears only when a task in it is not Normal, and each task link carries `returnTo` the record, so Done on the task page comes back. The thank-you tasks a deal's referral opens (`referral_thanks`) are linked to the source, so they list on its page; the Related to column of every task list links the source. A company's panel also lists its deals' tasks.

## Today

Sections in `todaySections`, in order: stat tiles; goal tiles; Next meeting; Overdue (the user's open tasks due before today, oldest first); Due today; Upcoming meetings; Stuck; Closing soon; Upcoming this week (due in the next 7 days); Key dates; and for managers, Team pipeline. Section headers show counts; a section with nothing in it is one line (`emptyRow`). Each task row has Done, a Snooze control (a select and a small button on one line, with a visually hidden "Snooze until" label; tomorrow, next week) and links to its records; both return to Today. Only the signed-in user's own tasks appear. Each section is drawn inside a `today-block b-<name>` wrapper (`todaySections` entries take `(db, actor, today, view)`).

**Stuck and Closing soon** (`today-attention.ts`, rules in `today-deals.ts`). A deal is stuck when it has no linked activity for 21 days (or none since creation), has sat in its stage over 30 days, has no next step, or its expected close date has passed. It is closing soon when it is expected to close within 14 days and is not stuck. A deal is in one group only and each row keeps its reasons. A banker sees their own deals (at most 10 per group); a manager or admin sees every open deal in their sight, Stuck grouped by banker (up to 5 per banker, each heading linking to `/deals?owner=<id>&attention=1`), Closing soon as one list with the banker's name.

**Team view** (`today-scope.ts`, `today-team.ts`). A manager or admin opens on the team: tiles for open deals, weighted pipeline, won this month, and calls and meetings this week, over every deal and activity inside their sight (the Team pipeline population, unassigned deals included). A "Mine | Team" switch above the tiles (`/?scope=mine`, `/?scope=team`) changes it; the last pick is saved with `user.setListOwner` under the list name `today`, in the person's own preferences. In the team view Team pipeline and Team key dates (everything overdue and the next 30 days, the same `listKeyDates` call as `/key-dates`, with the responsible banker) come straight after the tiles. An admin's own view leaves out personal tiles that read zero. A banker has no switch. Weighted pipeline carries the hint "Amount × chance to close" as a title and as a line under the figure (`StatTile.hint`). The goal tiles show Calls and Meetings this week once each (a month goal wins over a quarter goal for the weekly pace); the team view leaves them to the team tiles.

**Phone** (at most 640px, `phone-pages.css`). The Next meeting card (the banker's own next meeting: time, title, company, Prep when a company is linked, Log it to the record's `#log-meeting` form) is shown first, then Overdue, Due today, Stuck and the rest. Upcoming this week and Key dates fold under one line with `<details class="phone-fold">`; wide screens show them open (`::details-content`) and hide the Next meeting card, since Upcoming meetings lists it. No script.

The sidebar Tasks badge counts the user's open tasks due before today (`navCounts`).

## Stage tasks

A stage's task templates open tasks on every deal that enters it (`openStageTasks`; see [deals](deals.md#stage-tasks)): type and title from the template, due in business days, owned by the deal owner or the template's user. They show on the deal's Open tasks panel and on the owner's Today like any task. When a deal is given its first owner, its open tasks with no owner go to that owner (`deal.setOwner`).

## Imported tasks

Tasks loaded from a HubSpot file (`docs/import.md`) are made by `task.create` (and `task.complete` when the file says Completed) as `import:<admin id>`, with the file's owner, due date and notes. An import undo archives them (`archived_at`); `visibleSql` leaves archived tasks out of every list, count and badge.

## Teams

A task is stamped with a unit by trigger: its deal's, else its loan's, else its owner's, else its creator's. Every task read goes through `visibleSql` (`taskSelect(sight)` in `task-data.ts` puts the check on the team join (the owner join is a left join, so a task with no owner reads "Unassigned"), so every caller of the select gets it): the lists, the CSV, the record-page panels and Today show only tasks the viewer's sight covers. A task in another team answers 404 on `/tasks/:id`, like a missing one. A visible task whose linked deal or loan is hidden shows no link to it. Its breadcrumb then leads through the next visible parent (company, contact or referral source) and never names the hidden one. The new-task form offers only the deals and loans the viewer can see.

A task must stay visible to its owner. `task.create` and `task.reassign` refuse (400) an owner whose sight does not cover the task's unit, and a hand-over to a team the actor cannot see; the Reassign form lists only people who can see the task. Completing a task with "log as a note" skips links to a deal or loan the actor cannot see.
