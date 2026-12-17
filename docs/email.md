# Email from the CRM

A banker sends an email from a contact, company, deal or prospect list entry through their own Outlook mailbox. The CRM logs it on the timeline at once and keeps no copy of any attachment (there are none).

## Settings

| Variable | Value |
| --- | --- |
| `CRM_MS_SEND` | `1` turns sending on. Consent then also asks for the delegated permission `Mail.Send`. With it off, scopes and every page are unchanged and no Email button is drawn; the compose routes answer 404. Demo mode always has sending. |

A banker who connected Outlook before the flag was on has a connection without the permission. The compose page says "Reconnect Outlook to turn on sending" and links to `/me/outlook`; asking for the permission never pauses mail (`accessTokenFor` with `pauseOnReauth: false`, as for files). "Connect Outlook to send email" shows when there is no connection.

## Compose

`GET /contacts|companies|deals/:id/email` and `GET /prospecting/:id/entries/:entry/email` (admins, managers and bankers; analysts get 403 and no button). The Email button is in the header of contact, company and deal pages and on each prospect entry.

- **To** starts with the contact's primary address (a deal starts with its primary contact). Other contacts' addresses of the record are offered as suggestions. **Cc** is the same.
- Every To address must be a non-archived contact's email. Cc may also be an active staff member's email. Anything else is refused with "The CRM sends only to contacts. Add <address> as a contact first." before Microsoft is called. At most 20 recipients.
- **Template** and **Apply template** reload the page with a GET that carries the typed values (the same `_find` reload the pickers use): subject and message are replaced by the template with merge fields filled. No script.
- **OneDrive file** and **Insert OneDrive link** list the files in the record's linked folder and one level of subfolders, read with the banker's own token, and append "`<file name>: <OneDrive address>`" to the message. Nothing is listed when no folder is linked or the banker has no access in OneDrive (the page says why). The link opens only for people who already have access; nothing is shared. (The share-with-recipients action, which does create a link for the people in To, screens the file name first and makes no link when the name looks like an account, routing or Social Security number.)
- **Send** is refused while a merge field is still in the text.
- **Do not email.** When any To or Cc address belongs to a contact marked Do not email ([directory](directory.md#do-not-email)), the page warns "<name> is marked Do not email. Remove them from To and Cc before sending." and Send is refused with the same sentence before Microsoft is called.

The message is plain text. It is sent as simple HTML: blank lines make paragraphs, line breaks become `<br />`, everything is escaped, and `https://` addresses become links.

The compose page reads only what the sender can see: a deal the sender cannot see answers 404 (also from a prospect entry), and the one open deal named for a contact or company, with its `{{deal.*}}` merge values, is chosen among visible deals only. The files offered come from the folder in the sender's sight.

Sharing and Cc:

- **Share a file with the recipients** (shown with the OneDrive list) makes a view link only the To recipients can open, through the same code as the files panel (`createViewLink` with named people, whatever `CRM_SHARE_SCOPE` says), records "shared" on the timeline, and reloads the page with the link added to the message and the typed text kept. Team library files are links only: the CRM makes no sharing links for them, and the page says so.
- **Add as contact and send** appears when the Cc holds an address that is neither a contact nor staff. It checks the text and sender first, then creates a contact on the record's company (name from the part before the @) and sends. To addresses must still be existing contacts, and the sensitive-number check applies as always.

## Merge fields

Replaced the same way every time when a template is applied: `{{contact.first_name}}`, `{{contact.last_name}}`, `{{contact.full_name}}`, `{{company.name}}`, `{{deal.name}}`, `{{deal.amount}}`, `{{banker.name}}`, `{{banker.email}}`, `{{today}}`, `{{deal.outstanding_items}}` (the deal's outstanding document requests, one "- item" line each; blank, and so a warning, when none is outstanding).

- The contact is the one whose address is first in To (a shared address names none), else the record's own contact (a contact page, or a deal's primary contact).
- The company is the record's company, or the contact's one current employer. The deal is the deal page's deal, or the one open deal of the contact or company.
- An unknown field, or a known field with no value (no deal on a contact email), stays in the text as typed. The compose page lists each one in a warning ("`{{deal.name}}` is blank because there is no single open deal on this email"), and Send refuses until it is filled in or removed.

**Outstanding documents.** **Email the outstanding items** on a deal's Documents card opens Compose at `/deals/:id/email?prefill=requests` with the subject "Documents still needed for {{deal.name}}" and a body holding `{{deal.outstanding_items}}`, applied on first open only. Nothing is sent until Send. The demo's shared template "Outstanding documents" uses the same field.

## Sending and logging

1. Refused before any Graph call: empty subject or message, account, routing or Social Security numbers ("Remove account, routing or Social Security numbers before sending", the same filter mail sync uses), a merge field left in the text, a recipient that is not a contact, a recipient marked Do not email.
2. `POST /me/messages` creates the message in the banker's mailbox and returns its id and `internetMessageId`; `POST /me/messages/{id}/send` sends it and must answer 202. If the send fails, the draft is deleted, the page shows a plain message ("Outlook could not send this message. Nothing was sent.", busy, or no permission; never Graph's own text) and nothing is logged.
3. After the 202 the route runs `email.logSent`, which writes in one transaction: a `mail_messages` row keyed by the internet message id with its recipients, and an outbound `email` activity (origin `outlook`) linked to the record the compose started from, to each recipient contact whose address belongs to exactly one contact, to the companies they currently work at, and to the contact's one open deal. If logging fails, the message has gone and the sync of Sent Items logs it later, so the banker is not told it failed.
4. Mail sync finds the message in Sent Items by the same key it uses for every message (`mail_messages.internet_message_id`), adds only a sighting for that mailbox, and creates no second activity.
5. The form's idempotency key goes to `email.logSent`; submitting the same form again finds its receipt and sends nothing.

`email.logSent` (admins, managers and bankers; internal, so only the send route and the sequence runner run it and `/api/commands` refuses it with 403) requires an active connection of its own, known recipients and text without sensitive numbers. The audit row carries ids only, never the subject, body or addresses.

## Templates

`email_templates` (migration 0018): `name`, `subject`, `body`, `scope` (`shared` or `personal`), `owner_user_id` (set only for personal), `archived_at`, `version`. Names are unique among a scope's active templates, case-insensitively.

- Shared templates are managed by admins and managers in Settings, Email templates (`/admin/email-templates`) and offered to every banker on the compose page.
- Each banker manages personal templates on My email templates (`/email/templates`). Another user's personal template reads as 404 in every command, admins included; a banker changing a shared template gets 403.
- Commands, all audited and versioned: `emailTemplate.create` (name, subject, body, scope), `emailTemplate.update`, `emailTemplate.archive`, `emailTemplate.restore`. Analysts are refused. Archiving removes a template from the compose page and keeps the row.

## Demo

`src/demo/send.ts` answers create, send, discard and read of `/me/messages` in memory and never contacts the network. A sent message is put in the sender's demo Sent Items, so the next sync (Sync now on `/me/outlook`) sees it and de-duplicates it. The demo seed adds the shared templates "Intro to business banking" and "Document request" (by Marcus Oyelaran) and Priya Nair's personal "Quick check-in".

## Digest

The daily digest and the Monday summary are emails a person asks for themselves, sent through the same Graph code to their own address (`docs/digest.md`).
