# Email sequences

A sequence is a short series of emails sent from a banker's own mailbox, one step at a time, to contacts enrolled in it. Sending needs `CRM_MS_SEND=1` and the runner needs `CRM_MAIL_SYNC=1` (demo mode has both). With sending off, the sequence routes answer 404, no sequence page shows an enroll control, and nothing is sent.

## Tables (migration 0019)

- `sequences`: name, owner, `shared` flag, send window (`window_start`, `window_end`, `weekdays_only`), `daily_limit`, `archived_at`, `version`.
- `sequence_steps`: position, `delay_days` (business days after the previous step), template, `stop_on_reply`.
- `sequence_enrollments`: sequence, contact, banker, `status` (`active`, `paused`, `stopped`, `completed`), `current_step`, `next_send_at`, `started_at`, `stop_reason`, `pause_reason`. One active or paused enrollment per contact and sequence.
- `sequence_sends`: one row per `(enrollment, step)`, state `intent` or `sent`. The unique key is what prevents a second send of the same step.

## Building

Sequences are at `/sequences` (mine) and `/admin/sequences` (shared, managers and admins). A personal sequence is visible only to its owner (others get 404, admins included). A shared sequence may use only shared templates. Steps pick a template; the page shows each step merged for a sample contact and flags unknown or missing merge fields. A sequence with no steps, an archived template or an unknown merge field cannot enroll anyone. Steps are locked while any enrollment is active or paused. Archiving a sequence makes the runner skip its enrollments.

## Enrolling

- Contacts list: check rows, then "Enroll in sequence".
- Prospect list: check entries or enroll all filtered entries.
- Contact and deal pages: a sequence panel shows current enrollments and an enroll form.

Every route first shows a preview: who will be enrolled, who is skipped and why (archived, no email, excluded address, already in the sequence, company entry), the first send time, and whether the sender's Outlook is connected. Confirming runs `sequence.enroll`. Bankers manage only their own enrollments; managers, admins and analysts see all enrollments in shared sequences. Analysts cannot write. The Today page shows "Sequences sending today: N".

## Running

After each mail sync the runner first sweeps stop rules over all active enrollments, then sends what is due.

- Send time is the window start (`CRM_TIME_ZONE`) after the step's business days. Weekends are skipped; there is no holiday calendar.
- A send outside the window waits for the next window.
- The daily limit counts all of the banker's sequence sends (intent or sent) on the local day across all sequences, against the sequence's `daily_limit`.
- Merge fields are resolved at send time. A contact flagged sensitive, or an unknown merge field, pauses the enrollment instead of sending.

### No double send

1. `sequenceStep.claim` records an `intent` row and re-checks every stop rule in the same transaction, before the Graph call.
2. After a successful send, `sequenceStep.record` marks the row `sent`, schedules the next step or completes the enrollment, and logs the email on the timeline.
3. If the process dies between the two, the leftover intent is older than two minutes at the next run. The runner looks for the message in the banker's stored Sent Items (sender, recipient, subject, time). If found it is resolved as sent. If not, the enrollment is paused with `review_send`, and a banker chooses "It was sent" or "It was not sent: try again".
4. A busy mailbox releases the intent and retries in 30 minutes. A lost mailbox access pauses with `sender_unavailable`. Any other send failure keeps the intent and pauses with `review_send`.

## Stop rules

Checked at the sweep and again inside every claim:

- `archived`: the contact is archived.
- `no_email`: the address was removed from the contact or is on the sender's mail exclusions.
- `meeting`: a meeting activity linked to the contact was created after the enrollment started.
- `replied`: a logged inbound message from the contact's address is dated after the enrollment started, and the next step has `stop_on_reply`.
- `unenrolled` and `bounced`: chosen by a banker with Unenroll.

A stop writes a note "Sequence stopped: reason" on the contact timeline. Pause and Resume are manual.

## Commands

`sequence.create`, `sequence.update`, `sequence.archive`, `sequence.restore`, `sequenceStep.add`, `.update`, `.move`, `.remove`, `sequence.enroll`, `sequenceEnrollment.stop`, `.pause`, `.resume`, `.resolve`. The runner uses admin-only internal commands: `sequenceStep.claim`, `sequenceStep.record`, `sequenceEnrollment.hold`, `sequenceEnrollment.autoStop`.

## Demo

The seed adds the shared sequence "Broker intro, 3 touches" with three broker contacts enrolled by Priya a day ago. The first step is sent; one broker has replied and shows "Stopped: replied".
