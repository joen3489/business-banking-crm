# Email sequences

A sequence is a short series of emails sent from a banker's own mailbox, one step at a time, to contacts enrolled in it. Sending needs `CRM_MS_SEND=1` and the runner needs `CRM_MAIL_SYNC=1` (demo mode has both). With sending off, the sequence routes answer 404, no sequence page shows an enroll control, and nothing is sent.

## Tables

- `sequences`: name, owner, `shared` flag, send window (`window_start`, `window_end`, `weekdays_only`), `daily_limit`, `archived_at`, `version`.
- `sequence_steps`: position, `delay_days` (business days after the previous step), template, `stop_on_reply`.
- `sequence_enrollments`: sequence, contact, banker, `status` (`active`, `paused`, `stopped`, `completed`), `current_step`, `next_send_at`, `started_at`, `stop_reason`, `pause_reason`. One active or paused enrollment per contact and sequence.
- `holidays`: `on_date` (unique), `name`. Contact email rows carry `bounced_at`; stored mail carries `auto_reply`.
- `sequence_sends`: one row per `(enrollment, step)`, state `intent` or `sent`. The unique key is what prevents a second send of the same step.

## Building

Sequences are at `/sequences` (mine) and `/admin/sequences` (shared, managers and admins). Bankers and analysts also see the shared sequences, read-only, under "Shared sequences" on `/sequences` (name, step count and who made it); managers and admins get the link to `/admin/sequences` there instead. A sequence page's crumb leads to `/admin/sequences` for managers and admins on a shared sequence, else to `/sequences`. A personal sequence is visible only to its owner (others get 404, admins included). A shared sequence may use only shared templates. Steps pick a template; the page shows each step merged for a sample contact and flags unknown or missing merge fields. A sequence with no steps, an archived template or an unknown merge field cannot enroll anyone. Steps are locked while any enrollment is active or paused. Archiving a sequence makes the runner skip its enrollments.

## Enrolling

- Contacts list: check rows, then "Enroll in sequence".
- Prospect list: check entries or enroll all filtered entries.
- Contact and deal pages: a sequence panel shows current enrollments and an enroll form.

A contact Apollo found (`docs/enrichment.md`) is guarded: until someone has marked them as met or recorded a business purpose, `sequence.enroll` refuses with 409 and the sentence "<name> was found by Apollo and has not been met. Mark them as met, or record a business purpose for contacting them, before enrolling them in a sequence." Nothing is enrolled from that request. The preview shows the same sentence as that contact's skip reason and leaves them out of the confirm form. Writing to them one to one is not blocked.

Every route first shows a preview: who will be enrolled, who is skipped and why (archived, marked Do not email, no email, excluded address, already in the sequence, company entry), the first send time, and whether the sender's Outlook is connected. Confirming runs `sequence.enroll`. Bankers manage only their own enrollments; managers, admins and analysts see all enrollments in shared sequences. Analysts cannot write. The Today page shows "Sequences sending today: N".

## Running

After each mail sync the runner first sweeps stop rules over all active enrollments, then sends what is due.

- Send time is the window start (`CRM_TIME_ZONE`) after the step's business days. Weekends and the dates in the holiday calendar are skipped.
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
- `do_not_email`: the contact is marked Do not email (`docs/directory.md`). The stopped pill and timeline note read "contact is marked Do not email". Migration 0069 rebuilt `sequence_enrollments` to allow this reason.
- `no_email`: the address was removed from the contact or is on the sender's mail exclusions.
- `meeting`: a meeting activity linked to the contact was created after the enrollment started.
- `replied`: a logged inbound message from the contact's address is dated after the enrollment started, and the next step has `stop_on_reply`. Automatic replies (`auto_reply`) never count.
- `bounced`: the contact's address is flagged as bouncing (see below).
- `unenrolled`: chosen by a banker with Unenroll.

A stop writes a note "Sequence stopped: reason" on the contact timeline. Pause and Resume are manual.

## Holidays

Admins manage the calendar at `/admin/holidays`, linked from the shared sequences page. "Add US Federal Reserve holidays for <year>" (this year or next) computes New Year's Day, Martin Luther King Jr. Day, Washington's Birthday, Memorial Day, Juneteenth, Independence Day, Labor Day, Columbus Day, Veterans Day, Thanksgiving and Christmas in code. A Sunday holiday is observed on Monday; a Saturday holiday is not moved. Dates already listed are kept. The send schedule and the send window both use the calendar.

## Bounces and out-of-office replies

During mail sync, inbox messages are checked before they are stored, with deterministic rules and only the headers Graph returns (In-Reply-To, References, Auto-Submitted, X-Auto-Response-Suppress, Precedence, X-Failed-Recipients, Content-Type).

- A non-delivery report: a failure subject ("Undeliverable:", "Delivery Status Notification (Failure)", "Mail delivery failed"), a delivery-status content type or an X-Failed-Recipients header; a postmaster or mailer-daemon sender alone is not enough, and delay notices ("delayed", "will retry") are ignored. It counts only when it references one of that banker's sequence sends (a stored sent message id in In-Reply-To or References) or contains, as a whole address, the address of that banker's open enrollment (the X-Failed-Recipients header is read first); a report naming more than one open enrollment address matches nothing. Then the enrollment stops as `bounced`, the address is flagged, and the contact page and enrollments page show an "Email bounced" pill. Enrolling skips a flagged address ("Email bounced"). The report is never stored or logged; only the "Sequence stopped: bounced" note is. A report that references nothing is counted as skipped mail ("Delivery failure reports"). Changing the address on the contact clears the flag. Writers can also press "Email works again" beside the pill on the contact page: it asks for a short required note, clears the flag (`contactMethod.clearBounce`, audited with the note) and enrolling works again. A new bounce flags the address again. A reply is found from the stored message, so unlinking the logged email does not restart a stopped sequence.
- An automatic reply: Auto-Submitted `auto-replied`, Precedence `auto_reply` or `auto-reply`, an X-Autoreply or X-Autorespond header, or a subject starting "Automatic reply:" or "Out of Office:". It is stored as an inbound "Out of office reply" entry without its text, marked `auto_reply`, and does not stop the sequence.

Messages with account, routing or Social Security numbers follow the usual rule: automatic replies are skipped; a report is never stored.

## Teams

Sequences and enrollments carry a team (`unit_id`): a sequence takes its owner's (else its creator's), an enrollment its deal's (else the enrolling banker's). Sequences, steps, enrollments and sends follow the rules in `docs/teams.md`.

- A shared sequence appears in lists, pickers, the contact panel and Today counts only for viewers who see its team. Another team's sequence is a 404 on its page and in every command; commands on it leave no audit row.
- Enrollments listed on a sequence or on a contact, the "people in this sequence" count and "Sequences sending today" count only enrollments the viewer sees; an enrollment whose sequence is hidden does not appear.
- Enrolling against a deal the banker cannot see is a 404.
- Sequence names are unique among the sequences the creator can see, so two teams may use the same name.
- Two things are deliberately wider than sight: a contact can be in a sequence once (the "Already in this sequence" skip counts every team), and steps stay locked while anyone is enrolled, including people in a team the viewer cannot see (the page says only that people are enrolled).
- The runner, the stop sweep and the bounce matcher are system code that sees every team: they send, advance and stop enrollments for senders in any team, from the sender's own mailbox. A meeting with the contact ends an enrollment only when the sender can see that meeting, so another team's meeting never stops it.

## Commands

`holiday.add`, `holiday.remove`, `holiday.addFederal` (admins).

`sequence.create`, `sequence.update`, `sequence.archive`, `sequence.restore`, `sequenceStep.add`, `.update`, `.move`, `.remove`, `sequence.enroll`, `sequenceEnrollment.stop`, `.pause`, `.resume`, `.resolve`. The runner uses admin-only internal commands: `sequenceStep.claim`, `sequenceStep.record`, `sequenceEnrollment.hold`, `sequenceEnrollment.autoStop`.

## Demo

The seed adds the shared sequence "Broker intro, 3 touches" with three broker contacts enrolled by Priya a day ago. The first step is sent; one broker has replied and shows "Stopped: replied", one sent an out-of-office reply and stays active, and one address bounced and shows "Stopped: bounced" with a warning pill.
