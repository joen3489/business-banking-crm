# Activities

One timeline for calls, meetings and notes (email and the concept note arrive in later slices). An activity is tied to records through `activity_links`: one row per company, contact, deal or loan, each with how it was made (`manual`, `system`, `participant`, `concept`). An activity always has at least one link.

## Commands

| Command | Who | What |
| --- | --- | --- |
| `activity.log` | admin, manager, banker | Log a call, meeting or note. Input: `kind`, `occurredAt` (date or date and time, default now), `subject`, `body` (up to 20,000 characters), `direction` and `callOutcome` (calls only), `durationMinutes` (not notes), and any of `companyId`, `contactId`, `dealId`, `loanId` (at least one). A subject or a body is required. |
| `activity.update` | writers | Versioned. Manual activities only, by the author or a manager. |
| `activity.link`, `activity.unlink` | writers | Add one link, or remove one. The last link cannot be removed. |
| `activity.hide` | writers | A reason is required. The row stays; who, when and why are stored. |
| `activity.unhide` | admin, manager | |

Links added by the log command and `activity.link` also add `system` links: a deal's company, and the one company a contact currently works at (`company_contacts.ended_on` is null; a contact at two companies adds nothing).

Other slices create activities from their own handlers with `insertActivity(db, actor, now, {...})` (returns the id; it takes `origin`, `linkSource`, `mailMessageId` and `conceptDealId`) and `linkActivity(...)`, both exported from `src/commands/activities.ts`.

## Timeline

`timelineCard(db, { companyId | contactId | dealId | loanId }, { actor, before, hidden, limit })` in `src/http/pages/timeline.ts` draws the timeline: newest first, 50 at a time, with an "Older" link carrying `?before=<occurred_at>|<id>`. Each item shows its kind, time, author, subject, a 240-character excerpt with a `<details>` "more", and links to the other records it is linked to. A company's timeline also holds activities linked to its deals and to contacts currently at it, once each. Writers see Log a call, Log a meeting and Log a note forms at the top, which post with the record prefilled. Managers get a Visible / Hidden switch (`?hidden=1`); hidden activities are never shown to anyone else.

The timeline is registered as a panel in `companyPanels`, `contactPanels`, `dealPanels` and `loanPanels`.

## Pages and routes

- `GET /activities/:id`: the activity, its links (with unlink and link forms), edit, hide and unhide. A hidden activity is a 404 for non-managers.
- `POST /activities/log/:kind` (call, meeting, note), `/activities/:id/update`, `/link`, `/links/:linkId/unlink`, `/hide`, `/unhide`.
