# Activities

One timeline for calls, meetings and notes (email and the concept note arrive in later slices). An activity is tied to records through `activity_links`: one row per company, contact, deal, loan or referral source, each with how it was made (`manual`, `system`, `participant`, `concept`). An activity always has at least one link.

## Commands

| Command | Who | What |
| --- | --- | --- |
| `activity.log` | admin, manager, banker | Log a call, meeting or note. Input: `kind`, `occurredAt` (date or date and time, default now), `subject`, `body` (up to 20,000 characters), `direction` and `callOutcome` (calls only), `durationMinutes` (not notes), and any of `companyId`, `contactId`, `dealId`, `loanId`, `referralSourceId` (at least one). A subject or a body is required. An optional follow-up block adds `followUpWhen` (`tomorrow`, `in_3_days`, `next_week`, `in_2_weeks` or `custom` with `followUpDate`) and `followUpTitle` (default "Follow up: <subject>"): the same write creates a follow-up task for the actor linked to the same records. `completeTaskIds` finishes the listed open tasks in the same write. One receipt covers the activity, the task and the completions. Shortcut dates that land on a weekend move to the next Monday. |
| `activity.update` | writers | Versioned. Manual activities only, by the author or a manager. |
| `activity.link`, `activity.unlink` | writers | Add one link, or remove one. The last link cannot be removed. |
| `activity.hide` | writers | A reason is required. The row stays; who, when and why are stored. |
| `activity.unhide` | admin, manager | |

Links added by the log command and `activity.link` also add `system` links: a deal's company, and the one company a contact currently works at (`company_contacts.ended_on` is null; a contact at two companies adds nothing).

Other slices create activities from their own handlers with `insertActivity(db, actor, now, {...})` (returns the id; it takes `origin`, `linkSource`, `mailMessageId` and `conceptDealId`) and `linkActivity(...)`, both exported from `src/commands/activities.ts`.

## Timeline

`timelineCard(db, { companyId | contactId | dealId | loanId | referralSourceId }, { actor, before, hidden, limit })` in `src/http/pages/timeline.ts` draws the timeline: newest first, 50 at a time, with an "Older" link carrying `?before=<occurred_at>|<id>`. Each item shows its kind, time, author, title (`activityTitle` in `src/domain/activity-title.ts`: the subject, else the first eight words of the notes, else "No subject"; a subject that only repeats the kind, such as "Call", counts as none, so nothing reads "Call Call"; the activity page, `/activities` and the prep sheet use it too), a 240-character excerpt with a `<details>` "more", and links to the other records it is linked to. A company's timeline also holds activities linked to its deals and to contacts currently at it, once each. Writers see one row of Log a call, Log a meeting and Log a note buttons at the top, which stay in place when one opens; each folds open a form, beneath the row, (no JavaScript needed) that posts with the record prefilled: the time is now in the CRM's time zone (`CRM_TIME_ZONE`), a call's outcome defaults to the one the actor logs most (Connected at first) and its direction to Outbound. Each form ends with a Follow up block (due shortcut, custom date, task title). On a deal's timeline, open follow-up tasks of the deal's primary contact that the actor may finish appear as checked "Mark done" boxes. Managers get a Visible / Hidden switch (`?hidden=1`); hidden activities are never shown to anyone else.

A referral source's timeline holds the activity linked to it and the activity linked to the contact or company it stands for, the latter marked "via <contact or company>"; it carries the same Log a call, meeting and note forms. Activity another team's sight does not cover never appears there.

A contact's timeline also holds activities linked to any deal the contact is on (`deal_contacts`), each marked "via <deal>", and that contact's deals' history events (created, stage moves, won, lost, reopened, owner and amount changes) as compact rows labelled with the deal. A deal's timeline interleaves its own history with its activities and with activities on its contacts dated on or after the day the deal was created, marked "via <contact>". Activities are deduplicated. `?show=activities|all|history` (chips Activities / All / Deal history) filters both, and a timeline opens on Activities; the hidden switch shows hidden activities only, with no history rows. The activity page names the author of mail and calendar entries as "From your Outlook mail" or "From your Outlook calendar". Hidden activities, including private mail, follow the same rules as before. Older pages carry the filter in the cursor link.

## Calls and notes from a deal

The log forms on a deal page have a "Spoke with" picker (the deal's people, then the company's current contacts) that starts on the deal's primary contact; the choice is saved as the activity's contact link next to the deal link. The form also lists the deal's open tasks, and the open follow-ups of its primary contact, as "Mark done" checkboxes: follow-ups start ticked, other tasks start unticked. Ticked tasks are completed in the same transaction.

## Changes card

`changesCard` in `src/http/pages/record-changes.ts` is a panel on company, contact and deal pages after the timeline, visible to every staff role. It lists the last 25 `audit_log` rows for the record (`?changes=all` lists up to 200) with time, who (user name; `system:mail` and `outlook` as Outlook, `system:concept` as Concept intake, `import` as Import, other `system:` as System) and each changed field as "Label: old → new". Owner, stage, company, pipeline, primary contact and referral source ids show as names, cents as dollars and basis points as percent. `id`, `version`, `created_at`, `updated_at`, `created_by`, other ids, `*_json` fields, and `subject`, `body`, `body_text`, `body_preview` and `snippet` are never shown, and only the `company`, `contact` and `deal` record types are read, so mail audit rows never appear.

The timeline is registered as a panel in `companyPanels`, `contactPanels`, `dealPanels` and `loanPanels`.

## Pages and routes

- `GET /activities`: every visible activity, newest first, 50 a page, with filters for type (call, meeting, note, email), who logged it (Mine or a person), a date range (in the CRM's time zone) and a linked record type (company, contact, deal, loan, referral source). Each row shows when, type, subject, the records it is linked to and the author. Hidden activities are never listed, for any role. Every signed-in role can read it.
- `GET /activities/:id`: the activity, its links (with unlink and link forms), edit, hide and unhide. A hidden activity is a 404 for non-managers. The browser title is "Activity · <subject>" and the crumb reads "Activities / <deal> / <subject>", the parent being its first visible deal, else its company or contact (a deal the viewer cannot see is never named). **Add a follow-up task** opens `/tasks/new` titled "Follow up: <subject>", linked to the activity's deal, loan, company and contact, and returns to the activity with "Task added." (`activity-follow-up.ts`).
- `POST /activities/log/:kind` (call, meeting, note), `/activities/:id/update`, `/link`, `/links/:linkId/unlink`, `/hide`, `/unhide`.

## Time zone

`CRM_TIME_ZONE` (an IANA name, default `America/New_York`; the older `CRM_TIMEZONE` is still read) is checked at start-up and the server refuses to start on an unknown name. Times are stored as UTC ISO timestamps. The `datetime-local` fields of the log and edit forms are read as wall-clock time in that zone (`localTime` field kind, `src/domain/time-zone.ts`), and the quick-log default, the edit form and timeline times are shown in it. A time skipped by a clock change moves forward; a repeated hour reads as the first occurrence. Commands still take UTC (or a Z-suffixed time). "Today" for task due dates and badges uses the same zone.

### How dates and times read

One module draws every date and time a page shows: `src/domain/time-format.ts` (text) and `src/http/pages/when.ts` (the `<time datetime="…">` elements). A timestamp reads "Dec 12, 10:40 AM" on the `CRM_TIME_ZONE` clock, with the year added when it is not the current year. A date reads "Dec 13, 2026". Lists that show recency (the deal list's Last activity) say "Today", "Yesterday" or "3 days ago" for the last 7 days, then the date, with the full time in the `title`. The audit report and each Changes card say "Times are Eastern" (the zone's name) once, in the header. CSV downloads keep machine values: dates as `YYYY-MM-DD`, and the audit CSV's When column as local `YYYY-MM-DD HH:MM` on the same clock. `test/one-clock.test.ts` fails if a page module formats a timestamp by hand.

## Imported history

Activities loaded from a HubSpot file (`docs/import.md`) have origin `import`. They keep the file's date and author, show a small "Imported from HubSpot" marker in the timeline and "Origin: Imported from HubSpot" on the activity page, cannot be edited (only manual activities can), and can be hidden like any other. They are stamped by the same team rules below. An import undo archives them (`archived_at`); `visibleSql` leaves archived activities out of every list.

## Call report templates and call types

Calls and meetings carry a **call type** (`activities.call_type`, migration 0069): Prospect, Existing member, Referral source or Review (`src/domain/call-types.ts`, a fixed list). `activity.log` takes an optional `callType`; with none, a call or meeting takes the fixed rule: linked to a referral source, Referral source; else the first company it reaches (the company, the deal's, the loan's borrower, the contact's current employer, else the contact's own lifecycle) being a member, Existing member; anything else, Prospect. Review is only ever chosen, or set by a template. A note has no call type (400 if one is sent). `activity.update` changes it when one is given. The log forms and the edit form show a Call type select starting on the record's rule; the activity page lists it. After the meeting offers the same select for a meeting it logs (an Outlook meeting keeps its own details), and `meeting.afterSave` takes `callType`. Banker activity splits calls and meetings by type (`docs/reports.md`).

Call report templates are managed in Settings ([configuration](configuration.md#call-report-templates)). The call and meeting forms on record timelines, Log a call or note (`/activities/new`) and After the meeting have a **Call report template** picker with **Use template**: a plain GET that reloads the page with `?template=<id>` (and `add=log-call` or `add=log-meeting` on a record page, which opens that form), so the server draws the notes box with the template's headings and the call type with the template's, if it names one. Saving logs a normal call or meeting. The text is screened like any typed text, so an account number typed under a heading is still refused.

## Teams

Activities are stamped with a team (`unit_id`; `docs/teams.md`). A timeline, `/activities`, an activity page, the last-contact column and the "not contacted in N days" filter read only activities the viewer's team can see (`visibleSql`); another team's activity is a 404. A note logged on a shared company or contact is therefore private to the team that logged it. The first deal or loan link moves a note, call or meeting to that deal's or loan's team, so a note written on another team's deal is handed to that team; a logged email never moves and keeps its mailbox owner's team. `activity.link` is a 404 for someone who sees an email only because it is in their own mailbox. System notes (sequence stops) are stamped with the owning enrollment's team. Link chips, the "via" label, the link and unlink forms and deal history leave out any deal or loan the viewer cannot see. Hidden activities open only for managers whose own line includes the activity's team, and unhide needs the same. `linkedRecords` lives in `src/http/pages/timeline-links.ts` and takes the viewer's sight.

## Log a call or note from anywhere

`GET /activities/new` (admins, managers, bankers) is first in the New menu, on desktop and phone. "What kind" links choose Call, Meeting or Note (`?kind=`); the form has a "Who with" contact picker and a Company picker, each listing the viewer's own records first, then the same When, Subject, Notes and Follow up fields as the deal log form. Every new log form (a record's Log a call, meeting and note, and this page) prefills When with the minute the page opened and carries the same value in a hidden `occurredAtShown` field (`whenShownField` in `timeline-forms.ts`). When the posted When still equals it, the route drops it and `activity.log` stamps the moment of saving; a changed When is kept and validated as before. It posts to `POST /activities/log/:kind` (`activity.log`) and lands on the first linked record with `?saved=log`, which every page draws as a "Saved." notice. The same redirect and notice follow the log forms on record pages.

## After the meeting

`GET /meetings/after?activity=<Outlook meeting id>`, `?deal=<id>` or `?company=<id>` (admins, managers, bankers) is one form with one Save. It holds notes, how it went (Moving ahead, Needs more time, Not interested: the member's outcome, never a credit decision), a follow-up task (Tomorrow, In 3 days, Next week, a picked date, or none; In 3 days is preselected), a "Move to <next stage>" box when an open deal has a next open stage, "Someone new you met" (first, last, title, email, phone, role at the company and role on the deal; an empty role follows the title, so a CFO becomes CFO and an unmatched title becomes Other, never Employee) and the open tasks of the deal as "Mark done" boxes. `POST /meetings/after` runs `meeting.afterSave`, which nests `contact.create` (the duplicate guard and its "Create anyway" box apply), `dealContact.add`, `deal.move`, `task.create` and `task.complete` in one transaction, and returns to the deal (or company) with "Saved. Follow-up due Tue Dec 15. Undo".

Notes go onto the Outlook meeting when the sheet was opened from one (no second timeline entry): they are added after the calendar's own lines under "After the meeting:", and the calendar sync keeps them when the meeting is moved or renamed. Otherwise a new meeting "Meeting: <deal or company>" is logged, linked to the deal, company and new person. No notes and no outcome writes no meeting.

Each save keeps a receipt (`after_meeting_saves`: ids and versions, plus an Outlook meeting's earlier text). Undo (`POST /meetings/after/:id/undo`, `meeting.afterUndo`, only the person who saved) removes the new person from the deal and archives them, moves the deal back, reopens the tasks it finished, cancels the follow-up, deletes a meeting it logged or restores an Outlook meeting's earlier text. If any of those rows changed after the save, nothing is undone and the page says so. A save can be undone once.

Where the sheet opens: **Log it** on Today's meeting rows and the Next meeting card; **After the meeting** beside the log buttons on a deal and a company; **Add notes and follow-up** on a past or today's Outlook meeting page; **Log this meeting** on the prep sheet. A meeting on another banker's calendar is a 404 on the sheet, the save and the undo; only the calendar's owner and admins may use it, and only they see "From your Outlook calendar" on the meeting page.

## Add a person on a deal

"Add a person" on a deal lists this company's people first. Under it, "Not in the list? Add them here" takes a new person (first, last, title, email, phone, role at the company, role on the deal) through `dealContact.addNew`, which creates them at the company through the duplicate guard and puts them on the deal. It returns to the deal with "Person added to this deal."

## Notify a colleague

`activity_notices` (activity, user, sender, `seen_at`). Logging a call, meeting or note accepts `notifyUserIds`; `activity.notify` tells more people later from the note's page (**Notify a colleague** card, showing who opened it and who has not yet). Only active users other than the author whose sight covers the activity's team are offered and accepted; a repeat is ignored, and a request where everyone was already told answers 409. `activityNotice.markSeen` (internal) clears a notice when its reader opens the note or its record. No email is sent beyond the opt-in daily digest.
