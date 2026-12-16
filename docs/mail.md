# Outlook connection

Each banker connects their own mailbox once (calendar sync uses the same connection: see `docs/calendar.md`), through Microsoft Graph with delegated permissions. There is no tenant-wide mailbox access. Once connected, mail with known contacts is logged onto their timelines (sections below).

## Settings

`CRM_MAIL_KEY` is base64 of exactly 32 bytes. In entra mode it is checked at startup (`loadMailKey` in `src/mail/seal.ts`): a key of the wrong length or not base64 stops the server, and a missing key stops it when `NODE_ENV=production` or when `CRM_PUBLIC_ORIGIN` is not localhost. On a localhost origin outside production a missing key leaves the Outlook page saying the connection is not available on this server, and connect is refused with 404. In local auth mode the connection is always unavailable.

The Entra app registration needs the redirect URI `https://<host>/me/outlook/callback` (besides `/auth/callback`) and delegated permissions `User.Read` and `Mail.Read`. `Mail.Send` is requested only when `CRM_MS_SEND=1` (`docs/email.md`).

## Consent flow

Separate from sign-in, with its own state, nonce and PKCE row. It reuses `oidc_logins` with `return_to` set to `outlook:<user id>`: the sign-in callback refuses such a state, the consent callback refuses a sign-in state or one started by another user, and every state works once. The flow is bound to the browser that started it: `POST /me/outlook/connect` sets `crm_login=<32 random bytes, hex>` (`HttpOnly`, `SameSite=Lax`, `Path=/me/outlook`, `Max-Age=600`, `Secure` when the public origin is https), its SHA-256 is stored in `oidc_logins.browser_hash`, and the callback refuses (400) a state whose cookie is missing or different, then clears the cookie.

1. `GET /me/outlook`: the signed-in user's own status, mailbox, connected time, last success, paused reason and last error, buttons (Connect or Reconnect, Disconnect), and a plain-words list of what is logged and what is never stored. Analysts see it without buttons.
2. `POST /me/outlook/connect` (CSRF, admins, managers and bankers): redirects to Microsoft with scopes `openid profile offline_access User.Read Mail.Read`, `prompt=select_account` and `login_hint` set to the user's email.
3. `GET /me/outlook/callback`: checks state, exchanges the code (PKCE), validates the id_token with the sign-in validator, and requires its `oid` to equal the signed-in user's `users.entra_oid`; otherwise 403 "Connect your own mailbox". A refresh token is required. The mailbox address comes from Graph `GET /me?$select=mail,userPrincipalName` with the new access token. Then `mail.connect` runs as the system actor `system:mail-connect`.
4. `POST /me/outlook/disconnect` (CSRF): runs `mail.disconnect`.

The HTTP client is the one given to `createApp`, so tests use the fake identity provider in `test/fake-idp.ts`, which also answers Graph `/me` and the refresh grant.

## Secrets

The refresh token is sealed by `sealSecret` in `src/mail/seal.ts`: `v1:` + base64(12-byte random IV, ciphertext, 16-byte tag), AES-256-GCM, with additional authenticated data `<user id>:<connection id>`. A value opens only for its own user and connection. The sealed token lives only in `mail_tokens`. The consent route seals it before calling the command, so the plain token is never a command input; the handler writes `mail_tokens` in the command's transaction, and the audited outcome is the `mail_connections` row alone. Pages never read `mail_tokens`.

## Staff controls on logged email

- `mail.unlinkMessage` (`id` of the logged email activity, `linkId`, optional `alsoLinkIds`; admins, managers, bankers): removes one activity link. Allowed for admins, the banker whose mailbox saw the message (or who sent it from the CRM) and the owner of the linked company, contact or deal, or the loan officer of the linked loan; anyone else gets 403 and nothing changes. The message stays in the owner's mailbox and the stored copy stays for retention. If the link was the activity's only one, the logged activity is removed too (409 for a sequence send, which is hidden instead). A later sync, even from another mailbox, does not bring a removed activity or link back. The audit row holds ids only, never the subject or body. Company and deal links on the same email are separate, but `alsoLinkIds` takes them off in the same command: each must be a company or deal link on that activity and one the actor may unlink, or the whole command is refused (403, or 404 for an id that is not on the email) and nothing changes.
- On a timeline email entry from Outlook, writers see "Unlink from this record" when they may; it opens a confirmation page (`GET /activities/:id/links/:linkId/unlink-email`) listing the other company and deal links on the email that they may also unlink, ticked, to untick any to keep, on the record whose timeline they are looking at, and "View message" when they may open it. `POST /activities/:id/links/:linkId/unlink-email` runs the command and returns to the record.
- `GET /activities/:id/message`: the stored subject, body text, sender and recipients. Only the mailbox owner and admins can open it; everyone else, including other bankers and analysts, gets 404.
- The sync notice for a paused connection names the reason in plain words ("Microsoft no longer accepts the saved sign-in, so you need to reconnect"); a reason an admin typed is shown as typed.

## Commands

- `mail.connect`: only the system actor `system:mail-connect`, run by the consent callback; any other actor, including admins and bankers calling `POST /api/commands`, gets 403. The handler also requires `users.entra_oid` of `userId` to equal `entraOid` for an active user (403 otherwise). Creates the connection or re-activates it, clearing the pause reason and last error, and stores the sealed token. A reconnect after a disconnect resets `backfill_done_at`.
- `mail.disconnect`: the owner or an admin. Sets `disconnected` and deletes the user's `mail_tokens` and `mail_cursors` rows.
- `mail.pause`: admins and the system actor `system:mail` only. Sets `paused` with the reason and deletes the token that no longer works.

Another banker's connection reads as 404 in every command. `/admin/outlook` (admins only) lists every connection with banker, mailbox, status, paused reason, last success and last error, and an Open link to the banker's Not logged list when it is on: no tokens, no message text.

## Access tokens

`accessTokenFor(db, connectionId, { entra, fetch, mailKey })` in `src/mail/access-token.ts` unseals the refresh token, posts a `refresh_token` grant with the same scopes to the tenant's token endpoint, and returns `{ accessToken, expiresAt }`. The stored-row read joins `users.status = 'active'`, so a disabled user gets no token. A rotated refresh token is sealed and stored only if the stored sealed value is still the one that was used (`UPDATE ... WHERE sealed_refresh_token = <old>`). The token request times out after 30 seconds. On `invalid_grant`, `interaction_required` or `consent_required` it runs `mail.pause` as `system:mail` with the reason "Reconnect needed" and throws `ReconnectNeededError`; a stored token that cannot be unsealed pauses with "Stored token unreadable" and throws the same error, but only while the stored sealed token is still the one that was used: a connection reconnected meanwhile is not paused and the run fails instead. Pausing a connection that is already paused or disconnected is a no-op. Disabling a user (`user.disable`) pauses the connection with "User disabled" and deletes its tokens and delta links. A connection that is not active, or a failed token request, throws `AccessTokenUnavailableError`.

## Sync

`CRM_MAIL_SYNC=1` (entra mode, with `CRM_MAIL_KEY`) starts `startMailSync` from `server.ts`. `CRM_STAFF_EMAIL_DOMAINS` (comma-separated, required in entra mode) lists the credit union's own domains, which never match a contact; the connected mailbox's own domain is added too.

Every five minutes the runner syncs the active connections that are due, four at a time (`SYNC_CONCURRENCY`): Graph fetches overlap while SQLite writes stay serialized, so fifty mailboxes finish well inside the interval. `startMailSync` returns a stop function that clears the timer and waits for the run in flight. Each active connection whose `next_attempt_at` has passed takes a lease: one conditional UPDATE sets `lease_until` (now + 4 minutes) and a random `lease_token`, so only one runner proceeds. Each page extends `lease_until` where `lease_token` still matches; a run that lost its lease (or whose connection was paused or disconnected) stops without recording and returns `busy` or `paused`. `syncConnection(db, connectionId, deps)` in `src/mail/sync-runner.ts` also serves Sync now. It gets an access token with `accessTokenFor`, syncs `inbox` then `sentitems`, and ends with `mail.recordSync`, which acts only for the run holding the lease token and an active connection: it releases the lease, sets `last_success_at` and `backfill_done_at`, or `last_error`. A `ReconnectNeededError` ends the run quietly: the connection is already paused. A paused connection returns the outcome `paused` (notice "Outlook connection is paused", the reason is on the page); a connection not yet due returns `not-due`.

Failures other than throttling back off: `next_attempt_at` is 5, 10, 20 ... minutes ahead, capped at 6 hours, and `failure_count` counts them in a row (reset by a success). The eighth failure in a row pauses the connection with the reason "Sync failed 8 times in a row: <last error>" and deletes its token, so the banker reconnects. A 429 or 503 is not a failure and does not count.

Graph client (`src/mail/graph.ts`, `fetch` injectable): `GET /me/mailFolders/{folder}/messages/delta` with `$select` (id, internetMessageId, conversationId, subject, from, toRecipients, ccRecipients, sentDateTime, receivedDateTime, body, categories, isDraft) and `Prefer: outlook.body-content-type="text", IdType="ImmutableId", odata.maxpagesize=50`; every Graph request times out after 30 seconds. A folder's first sync adds `$filter=receivedDateTime ge <now - 30 days>`. Next links are followed (only on the Graph origin). The delta link is saved in the same transaction that stores the final page; on every earlier page the `@odata.nextLink` is saved in `mail_cursors.next_link`, so a backfill stopped by a 429, a failure or a restart resumes there instead of at page 1. A page is stored, and a position saved, only while the connection is `active`: after a disconnect or pause nothing more is stored and no deleted cursor is recreated. `@removed` items are ignored. A 410 or `SyncStateNotFound` deletes the cursor (delta and next link) and restarts the 30-day window; messages are deduplicated by internet message id and by sighting. 429 and 503 set `next_attempt_at` from `Retry-After` (60 seconds when absent) and stop the run. A 401 gets one new access token and one retry. Calendar invitations are recognised by `@odata.type` `#microsoft.graph.eventMessage*`.

## Matching and storing

`mail.storeMessages` (system actor `system:mail` only) stores one page. Per message, in order, the first rule that applies decides:

1. Skipped and counted: draft, calendar invitation, category `CRM private` (any case), an address or domain the banker excluded, subject and body together (joined by a newline) refused by `sensitiveReason` (`src/domain/sensitive.ts`), no matching contact, internal only.
2. Otherwise it is stored.

Outside addresses are those on from, to and cc that are not on a staff domain or the mailbox's domain. An address matches a contact only when it equals the `email` `value_normalized` of exactly one non-archived contact; an address on two or more contacts never matches. One message is one `mail_messages` row (unique by internet message id), its `mail_recipients`, a `mail_sightings` row for each mailbox and Graph id, and one `email` activity (origin `outlook`, inbound for Inbox, outbound for Sent Items, body excerpt up to 20,000 characters) linked as `participant` to each matched contact, to every company they currently work at, and to a deal only when the contact is on exactly one open deal (through `deal_contacts` or as primary contact). A company implied by the one contact's single employer is a `system` link. The same message seen in a second banker's mailbox adds only a sighting and any new links.

A message already logged that arrives again with `CRM private` hides its activity (`hidden_by` `system:mail`, reason "Marked CRM private in Outlook"); the stored copy stays. The category in any banker's mailbox hides the shared activity for everyone, by design.

Contacts, companies and the deal are linked only when the message is new or this mailbox's sighting of it is new, so a link staff removed is not added back when the same message is delivered again. `activity.hide` and `activity.unhide` on an activity that is not manual audit only its id, version and `hidden_*` fields, never the subject or body.

`sensitiveReason` reads the subject and body together after turning Unicode dashes and non-breaking spaces into plain ones. It refuses: bank wording ("routing number", "account number", "wire instructions"); runs of 12 to 17 digits; nine digits, grouped with spaces or hyphens, that pass the ABA checksum; any run of four or more digits (spaces and hyphens allowed inside, dates and bare years excepted) within 40 characters of account, acct, a/c, checking, savings, routing, ABA, RTN or "member no/number/#"; `###-##-####` with hyphen, dot or space separators; "SSN", "SS#" or "Social (Security)" followed by nine digits; and a date of birth, only when "DOB", "date of birth", "birthdate" or "born" is within 40 characters of a date. Ten and eleven digit phone numbers, amounts, invoice numbers, dates and ZIP+4 pass.

Skips are kept as counts in `mail_skip_counts` by connection, day and reason: reasons `draft`, `invitation`, `private`, `excluded`, `sensitive`, `no_contact`, `internal_only`, `malformed` (a message that does not parse is dropped by the runner, so one bad message cannot stall a folder). No subject, sender or body is kept for them, with one exception: `no_contact` mail when the banker turned on the private list (below). Audit rows of sync carry counts and ids only; message bodies, subjects and addresses never reach `audit_log`.

## Commands

- `mail.storeMessages`, `mail.recordSync`, `mail.prune`: `system:mail` only (other actors get 403). They are system heartbeats: the runner sends them under random idempotency keys, so the gateway writes no receipt for them and does not hash their bodies. `mail.recordSync` writes an audit row only when something changed: a failure, a pause, the first success or the end of the backfill, or a recovery from failures; a routine success changes only the lease and is not audited. `mail.prune` deletes receipts older than 7 days and `mail_skip_counts` rows older than 14 days (counted from `asOf`, default now), writes no audit row, and runs at start-up, daily (`startDailyPrune`, timer unref'd) and at the start of every sync run (`syncAllDue`, using the run's clock).
- `mailUnlogged.setting` (`enabled`; admins, managers and bankers, own connection only, 404 when there is none) turns the private list on or off; turning it off deletes the kept rows. `mailUnlogged.dismiss` (`id`; own rows only: another banker's, an admin's and a manager's read as 404) blanks one row. Neither audit row carries an address or a subject.
- `mailExclusion.add` (`value`: an address or a domain, lowercased, `@` prefix allowed) and `mailExclusion.remove` (`id`): admins, managers and bankers, for their own exclusions only; another banker's row reads as 404.

## The Not logged list

`mail_connections.keep_unlogged` is off for every connection, new or old, until the banker ticks "Keep a private list of mail from people who are not contacts" on `/me/outlook`. When it is on, an Inbox message that would be skipped as `no_contact` is also kept in `mail_unlogged`: the sender address (lowercased), the sender's display name, the subject, the received time and the internet message id, once per connection and message id. Nothing else is kept: no body, no recipients, no attachments. Only a message that passed every earlier rule gets this far, so a draft, an invitation, a `CRM private` message, an excluded address, a message whose subject and body fail `sensitiveReason` and a message with only credit union addresses are never kept. A message is not kept when its sender is on a staff domain, when it has no internet message id, or when it was received more than 14 days before the sync. Sent Items are never kept.

Rows are visible only to the banker whose connection holds them, and to admins by connection id. `mail.prune` deletes rows created or received more than 14 days ago, in the same run as skip counts. A disconnect, turning the setting off and disabling the user delete all of a connection's rows. A dismissed row keeps only its internet message id until the 14 days are over, so a message Outlook delivers again does not return to the list. A contact added for the sender makes later mail match normally; the message already on the list is not logged retroactively.

- `GET /me/outlook/not-logged`: the signed-in banker's own list, newest first: sender, subject and received time, with at most 200 rows. An admin may open `?connection=<connection id>` to read (no buttons). Everyone else, including managers and analysts, and any other banker's id, gets 404.
- `GET /me/outlook/not-logged/:id/contact` opens New contact with first name, last name and email from the sender, and the company when exactly one non-archived company's website domain is the sender's domain. `GET .../:id/relationship` opens New relationship with the second person from the sender and the subject, without "Re:" and "Fwd:", as the deal name (the first pipeline is preselected for it; the Referral source box is in the Deal section). Both are the owner's own rows only (404 otherwise) and carry the row id in a hidden field: once the contact or relationship is saved, the row is removed.
- `POST /me/outlook/not-logged/:id/dismiss` removes a row; `POST /me/outlook/not-logged/setting` saves the setting. In demo mode, saving it on also reads the demo inbox again (`mail.disconnect`, then the demo connect and one sync), so the list fills at once (see [demo](demo.md)).

## Page and routes

`/me/outlook` also shows Sync now (active connection), the last sync result, skip counts for the last 14 days by reason (counts only), and the exclusion list with add and remove forms. Everything is the signed-in user's own.

- `POST /me/outlook/sync`: runs `syncConnection` for the user's own connection and redirects with `?sync=<result>`.
- `POST /me/outlook/exclusions`, `POST /me/outlook/exclusions/:id/remove`.

Logged email appears on contact, company and deal timelines like any activity, marked "Logged from Outlook". Email the CRM sent itself reads "Sent from the CRM"; meetings from the calendar read "From Outlook calendar". When files are off (`CRM_MS_FILES` unset, not demo) the Outlook connection page adds the line "Files, calendar and sending are turned on by your administrator." under the rules.

Meetings from the banker's calendar are logged the same way: `docs/calendar.md`. Their skip counts appear on the same page under `event_` reasons.

## Teams

Mail stays private to the banker whose mailbox holds it, in every team. Sync stamps the logged email and meeting with the mailbox owner's team and links an open deal only when that owner can see it (`onlyOpenDeal` takes the mailbox owner's sight). One email seen in two mailboxes is one activity: a logged email is visible to anyone whose own mailbox holds it, whatever team it is stamped with, so two walled bankers each see it and neither sees the other's notes. A stored message still opens only for the mailbox owner and admins, in the same team or not. Unlinking refuses a link to a deal or loan the actor cannot see. The upcoming-meetings section reads only the banker's own connection.
