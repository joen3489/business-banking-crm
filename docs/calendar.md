# Calendar sync

A banker's meetings with known contacts are logged as meeting activities, from the same Outlook connection as mail (`docs/mail.md`). It works like mail logging: the banker's own connection, deterministic matching, nothing stored that the rules forbid, and visible only to that banker and admins where it concerns the connection.

## Settings

`CRM_MS_CALENDAR=1` turns calendar on. Consent then also asks for the delegated permission `Calendars.Read` (read only; nothing is created, changed or deleted in the calendar). The scopes are built in `outlookScopes` (`src/mail/consent.ts`) from a list of flag and scope pairs. With the flag off, scopes, sync and every page are unchanged. Demo mode always has calendar.

A connection made before the flag was turned on lacks the permission. Its calendar read is refused (`consent_required`, or a Graph 403): mail keeps syncing, the connection is not paused, and the Outlook page says "Reconnect Outlook to turn on calendar". The calendar is not asked for again until the banker reconnects.

## Sync

After the folders, each run of the five-minute mail sync (same lease, concurrency limit, backoff and pause rules) reads the calendar window for its connection: `GET /me/calendarView` from 30 days back to 60 days ahead, with `Prefer: outlook.timezone="UTC"`, pages of 100, followed on the Graph origin. `$select` is id, iCalUId, subject, start, end, originalStart, location, organizer, attendees, isCancelled, sensitivity, categories, lastModifiedDateTime and type: never the body, body preview or online-meeting details. The token is requested with the calendar scope only. The window is read in full and stored in one command (`calendar.storeEvents`, `system:mail` only); a failed or throttled read stores nothing. A Graph 403 or a missing permission is recorded by `calendar.noteProblem` instead of failing the run. Delta is not used: change detection is by iCalUId and `lastModifiedDateTime`.

## Matching and storing

The organizer and attendees that are not on a staff domain or the mailbox's domain are the outside addresses. Per event, the first rule that applies decides:

1. Cancelled by Microsoft (`isCancelled`): the row is marked cancelled.
2. Skipped and counted: sensitivity `private` or `confidential` (`event_private`), category `CRM private` (`event_crm_private`), an address or domain the banker excluded for mail (`event_excluded`), subject or location refused by `sensitiveReason` (`event_sensitive`), no outside address (`event_internal`), no matching contact (`event_no_contact`).
3. Otherwise it is stored.

An address matches a contact only when it equals the email of exactly one non-archived contact; an address on two contacts never matches. One event is one `calendar_events` row (unique by connection and iCalUId; one occurrence of a series is `<iCalUId>#<original start>`) and one `meeting` activity (origin `outlook`): subject, start, duration, and a body of `With: <matched contacts' names>` and `Location: <place>`. A location that holds a web address is not stored. The activity links to each matched contact, their companies and their one open deal, exactly as mail does. The Graph event id is kept only as a SHA-256 hash. A meeting in two bankers' calendars shares one activity.

- A moved or renamed event updates its activity (time, subject, body) and row. An event whose `lastModifiedDateTime` and cancelled state are unchanged writes nothing, so reading the same window again is idempotent.
- A cancelled event keeps its activity, which the timeline shows struck through with a "Cancelled" pill. An event inside the window that Microsoft no longer returns (the banker deleted it) is treated as cancelled; it is restored if it returns. An event moved beyond the end of the window reads as cancelled until it is back inside.
- An event that becomes private after it was logged hides its activity ("Marked private in Outlook").
- Skips are counts only, in `mail_skip_counts` under the `event_` reasons, keyed by the event's day and rewritten at every full read so the same event is never counted twice. Subjects, attendees and places of skipped events are not kept. Audit rows hold counts and ids only.

## Pages

- Today: "Upcoming meetings" above "Stuck", the signed-in banker's own meetings in the next seven days, soonest first: time, subject, contact and deal links and a Prep link to the meeting's prep sheet (`/companies/:id/prep?meeting=<activity id>`, see `docs/insights.md`) when the meeting has a company, else to the deal (or the contact when there is none). Drawn once the banker's calendar has been read. It reads only the banker's own connection's rows.
- `/meetings` (in the sidebar under Today and Tasks): the signed-in banker's own meetings from Monday of this week to the end of next week, in two cards, each with its Prep link (as on Today) and an **After the meeting** link to `/meetings/after?activity=<id>`. It lists meetings from the banker's own calendar connection (`ownMeetingsBetween`, keyed by `mail_connections.user_id`, never another banker's, an admin's included) and meeting activities the banker logged themselves that are not calendar rows. Records they link to are filtered by sight. Until the calendar has been read the page links to the Outlook connection. `test/meetings-page.test.ts` proves another banker's and an admin's meetings never appear.
- Contact, company and deal timelines show future, uncancelled meetings under an "Upcoming" heading above "Past activity".
- `/me/outlook` shows a Calendar card (status, last error, what is and is not stored) when calendar is on, and the calendar skip counts with the other counts.

## Demo

The demo provider answers `calendarView` for Priya and Tom with fictional events dated from now: two upcoming meetings with known contacts, one past meeting, one private event and one internal-only meeting (both skipped), and one upcoming meeting with a known contact that the second read reports as cancelled (use Sync now on the Outlook page).

## Notes after a meeting

A banker can save notes onto the meeting activity itself from the After the meeting sheet (`docs/activities.md`). They sit after the sync's own lines, below "After the meeting:". When the meeting is moved or renamed the sync rewrites its own lines and keeps everything from that mark on. The sheet, its save and its undo answer 404 for any banker whose own connection does not hold the meeting; admins may use any. Today's "Upcoming meetings" also lists the meetings of today that have already started, each with a Log it link.
