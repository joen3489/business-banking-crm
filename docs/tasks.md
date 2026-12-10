# Tasks and Today

A task has an owner, a title, a type, a priority, an optional due date and notes, and may link to one company, contact, deal and loan. Status is `open`, `done` or `cancelled`; `completed_at` is set exactly when a task is not open (cancelling stamps it too). Tasks the system opens carry a `system_key`.

## Commands

Every staff role may call every task command; the handler decides on the task.

| Command | Who | What |
| --- | --- | --- |
| `task.create` | all staff, analysts included | `title`, `type` (default other), `priority` (default normal), `ownerId` (default the actor; disabled users refused), `dueOn`, `notes`, and any of `companyId`, `contactId`, `dealId`, `loanId`. A deal also fills its company when none is given; a loan fills its borrower. |
| `task.update` | owner, creator, managers | Versioned. Open tasks only: title, type, priority, due date, notes. |
| `task.complete` | owner, creator, managers | Versioned. With `logActivity`, a call, email or follow-up task that links a record also inserts a note (`insertActivity`) on the same records with the task title and notes. Analysts cannot log activity; other types or unlinked tasks are refused. |
| `task.snooze` | owner, creator, managers | Versioned. `until` is `tomorrow` or `next_week`; the due date moves to that business day (a weekend lands on Monday). Open tasks only. |
| `task.cancel`, `task.reopen` | owner, creator, managers | Versioned. Cancel needs an open task; reopen a done or cancelled one. |
| `task.reassign` | managers, or the owner handing over their own task | Versioned. Open tasks only, to an active user. |

## Pages

- `GET /tasks`: tabs Mine (default), Team, Created by me and Done (completed in the last 30 days, your own unless another owner is chosen); filters for type, priority and owner. Open tabs group tasks as Overdue, Today, This week (next 7 days), Later and No date. A Done button completes a task in one click for those who may. `GET /tasks.csv` downloads the same filtered list.
- `GET /tasks/new`: the create form; `?companyId=&contactId=&dealId=&loanId=` preselect links.
- `GET /tasks/:id`: details, links, and edit, complete (with a log-as-note checkbox where allowed), cancel, reassign and reopen for those who may.
- `POST /tasks` and `POST /tasks/:id/{update,complete,cancel,reopen,reassign}`. Done returns to the page it was clicked on.
- Every role may read every task.

## Panels

An "Open tasks" panel with a quick-add form sits before the timeline on company, contact, deal and loan pages (`task-panels.ts`). A company's panel also lists its deals' tasks.

## Today

Sections in `todaySections`, in order: stat tiles for the signed-in user; Overdue (the user's open tasks due before today, oldest first); Due today; Deals needing attention (the user's open deals expected to close in the past or within 14 days, with no linked activity for 21 days or none since creation, or in stage over 30 days; at most 10, each with its reasons); Upcoming this week (due in the next 7 days); Key dates (the next 30 days, linking to `/key-dates?owner=mine`); and for managers, Team pipeline. Section headers show counts; a section with nothing in it is one line (`emptyRow`). Each task row has Done, a Snooze control (a select and a small button on one line, with a visually hidden "Snooze until" label; tomorrow, next week) and links to its records; both return to Today. Only the signed-in user's own tasks appear.

The sidebar Tasks badge counts the user's open tasks due before today (`navCounts`).
