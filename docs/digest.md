# Daily digest

A banker, manager or admin can ask for one email each weekday morning with what needs them. It is off until the person turns it on, goes to nobody else, and is sent from their own Outlook mailbox to their own address. Nothing is sent to members. This is the business purpose for the email (`docs/spine.md`: no automatic email without one).

## The page

`/me/digest` (account menu, Daily digest; admins, managers and bankers, analysts get 403) shows:

- Whether sending is ready. In demo mode it says "Demo: digests are shown here instead of sent." and nothing is ever sent. With `CRM_MS_SEND` off it says sending is turned off. With no Outlook connection, or one without `Mail.Send`, it says "Connect Outlook to send email" or "Reconnect Outlook to turn on sending" and links to `/me/outlook`.
- The setting: Email me this digest every weekday morning (off by default) and Send it at 6, 7 or 8 AM (default 7, in the CRM's time zone). Save answers "Saved.". Managers and admins also see "Also email me the executive summary on Monday at 7 AM".
- What the digest would hold right now. Empty sections are left out; with nothing at all it says "Nothing needs you today."

## What the digest holds

Built by `buildDigest` (`src/digest/content.ts`) from the same queries as Today, through the person's own sight, so a deal, task or loan in a team they cannot see never appears:

- For you: notes a colleague told the person about that they have not opened yet (the For you block on Today).
- Overdue tasks and tasks due today (the Overdue and Due today blocks).
- Today's meetings from the person's own calendar connection.
- Deals assigned to the person since the start of yesterday: open deals that someone else reassigned to them or created for them (`deal_events`).
- Stuck deals: the person's own, by the rule in `src/http/pages/today-deals.ts` (`classifyDeal`).
- Relationships due for a touch: the person's own tiered companies past their tier's cadence, with the reason ("31 days since last contact, tier A is 30"), by the same query as Today (`src/domain/touch.ts`).
- Maturities in the next 30 days (the Key dates query, maturities only).
- Ticklers due in the next 30 days (the Key dates query, ticklers only).

Each section lists at most ten items and then "and N more". Each item is followed by its CRM address, built from `CRM_PUBLIC_ORIGIN`. The body is plain text, sent as escaped simple HTML like a compose email. It carries only what Today already shows the person, never account numbers.

## Sending

`src/digest/runner.ts` checks once a minute (`startDigestRunner`, started by `src/server.ts` with `CRM_AUTH_MODE=entra`, `CRM_MAIL_SYNC=1` and `CRM_MS_SEND=1`; never in demo mode). A digest is due on Monday to Friday, from the chosen hour until three hours later, for a person with an active Outlook connection and an active account.

1. `digest.claimSend` inserts the `digest_sends` row for the person, local day and kind (`daily` or `monday`). The row is unique, so a restart, a second pass or a second server finds it and sends nothing.
2. The message is created and sent through the same Graph code as `docs/email.md` (`userSender`), from the person's own connection to the connection's own mailbox address. Another banker's connection is never used.
3. `digest.settleSend` marks the row `sent`, `failed` or `skipped`. A failed send is not tried again that day. A digest with nothing in it is recorded as `skipped` and no email is sent.

Audit rows carry ids, the day, the kind, the state and the item count only; no subject, body or address is stored.

## Monday summary

A manager or admin who ticks the Monday box gets the executive summary (`docs/reports.md`, `/reports/summary`) by email on Monday from 7 AM, once per Monday, sent the same way. The email holds the quarter's goal, closed, commit and pipeline figures, stuck deals, won and lost this month, the top 10 open deals and a link to the page, as plain text with no charts. The figures come from `buildSummary` under the leader's own sight.

## Storage and commands

Migration 0055: `digest_preferences` (one row per person, `id` is the user id, `enabled`, `send_hour` 6, 7 or 8, `monday_summary`, `version`) and `digest_sends`.

- `digest.setPreference` (admins, managers and bankers; versioned; a different user id is a 404; bankers may not turn the Monday summary on).
- `digest.claimSend` and `digest.settleSend` are run by the server only; the JSON API refuses them.
