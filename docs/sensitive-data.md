# Sensitive data

The CRM never stores account or routing numbers, Social Security numbers or a full date of birth in any text a person types. The same detector (`sensitiveReason` in `src/domain/sensitive.ts`) screens mail, calendar events and every command.

## What is refused, and where

`screenInput` (`src/commands/screen.ts`) runs for every command after its input is parsed and before anything is written. Every text value in the input is checked, nested values included. A hit answers 400 with a plain message, for example "Notes: this looks like a Social Security number. Remove it; the CRM never stores it.", and nothing is stored. On a form the banner reads "Couldn't save Notes: this looks like a Social Security number. ...", naming the field by the form's own label.

This covers every free-text field of every command, among them:

- Activities: subject and body of notes, calls and meetings, on create and update; file activity names.
- Tasks: title and notes. The note written when a task is completed copies text that was already screened.
- Companies, contacts, deals, loans, referral sources, vendors and their reviews and contacts: names, notes, descriptions, purpose, collateral, lost detail and similar fields.
- Custom field text values, on a record form and through `customValue.set`.
- Prospect lists and entry notes.
- Email templates and sequence steps: subject and body.
- Reports, pipeline and choice labels, holidays and unit names.

Not screened by this check: values that are identifiers by shape, from an explicit allow-list in `screen.ts` (a whole record UUID under any name; an address under `email` or a name ending in `Email`; a link with no spaces under a name ending in `Url`; a Microsoft Graph id under `driveId`, `itemId`, `siteId`, `parentId`, `messageId`, `eventId` or `graphId`; a `loanNumber` of letters, digits and dashes). Any other text is screened whatever its field is called, so prose typed under an id-like name is still refused. Also not screened here: the mail, calendar and email commands, which run their own screen. Mail and calendar items that fail it are skipped and counted, and never reach the private Not logged list, which keeps only the sender, subject and date of mail from non-contacts that passed it, for 14 days and only when the banker turned it on (see [mail](mail.md)); a sent email that fails it is refused. A sequence message whose merged text fails it stops the enrollment with reason `sensitive`. Record ids pasted into text are ignored.

An import row with such text is a row error and the row is not stored; for notes, calls, meetings and tasks loaded from HubSpot the failed-rows CSV and the batch summary also withhold the cell and the row's name (see [import](import.md)). Loan numbers like `DL-1002`, amounts, 10 and 11 digit phone numbers, ZIP codes and dates without birth wording pass. The exact rules are in [mail](mail.md).

## Folder links

A folder's `driveId` and `itemId` must look like Graph ids (letters, digits and `! . : , @ - _`), and its `webUrl` must be an https SharePoint or OneDrive for Business address (`*.sharepoint.com`, or the demo's own host in demo mode); see [files](files.md).

## Server log

An error reaches the server log as its name, its message cut to 200 characters and its first five stack frames (`errorSummary` in `src/ops/log-error.ts`), never as the whole object, whose other properties can carry a request body.

## File names

A file's name is screened by the same rules before the CRM shares or uploads it. A name such as `Acct 4471 statement.pdf` or `Checking 2291 Nov.pdf` (four or more digits near a bank word) is refused with the usual notice, before any OneDrive link or upload is made, so a file is never shared without a timeline note. Names with a year (`2025 tax return.pdf`) or no bank word pass. The rule is not loosened for names: four digits beside "checking" or "account" are indistinguishable from the end of an account number, so such files are renamed first.

## Business card photos

The text a card photo is read into is screened before anything else is done with the photo. If it shows an account, routing or Social Security number (or a date of birth), the photo is deleted from the server, is never uploaded to OneDrive, and the banker is told "The photo was not kept because it shows an account, routing or Social Security number." The text itself is not shown again. See [cards](cards.md).

## Redacting a field

Text stored before the screen existed, or text that got through, can be removed by an administrator. The command `record.redact { recordType, recordId, field, reason }` (admin only) works in one transaction:

1. It replaces the field on the live row with `[redacted]` and raises the row's version. A custom value of a number, money, date, choice, yes or no, or person field cannot hold that text, so redaction clears it instead (the value row is removed, as when a banker empties the field).
2. It replaces that field in the before and after snapshot of every `audit_log` entry of the record.
3. It reaches the copies of the text. For an email activity, the same field of the stored mail message (`subject`, or `body_text` for the body) becomes `[redacted]`, so `/activities/:id/message` no longer shows it. For a field an import fills (a contact's title, a deal's name, a custom field named by a CSV column), the cell holding that value in the `payload` of every source record linked to the row becomes `[redacted]`; the row hash and the rest of the payload stay.
4. It writes its own audit entry: who, when, the record, the field name and the reason. The removed text is never copied anywhere.

Record types and fields: `activity` (subject, body), `task` (title, notes), `deal` (name, lost detail), `company` (notes, DBA name), `contact` (notes, title), `loan` (notes, collateral), and `custom_value` (`recordId` is the record holding the value, `field` the custom field id). Redaction does not unhide an activity, and a hidden activity stays hidden.

Redaction replaces text on that record only. A copy elsewhere (an activity logged from a task's completion, for instance) is redacted separately.

In the app, admins see a folded "Redact a field" form on an activity and on the Changes panel of a company, contact or deal: pick the field, give a reason.

## What an examiner sees

`mail_messages` and `source_records` stay append-only too. Their triggers allow only the redaction: the message's subject or body text may become `[redacted]`, and a source record's payload may change, each only while an unapplied `audit_redactions` row names the activity (and that field) or the linked record. Identity columns are pinned and every other update or delete is refused.

`audit_log` stays append-only. A database trigger refuses every UPDATE and DELETE except one: rewriting `before_json` and `after_json` of an entry of a record while an unapplied row for that record exists in `audit_redactions`. The command writes that row and marks it applied in the same transaction, so no redaction can stay open. `audit_redactions` also refuses deletes and any update other than marking a row applied. After a redaction the history shows `[redacted]` where the text was, the redaction entry names the administrator, time, field and reason, and `audit_redactions` keeps one row per redaction.

## What leaves the credit union (enrichment)

A lookup at Apollo, RelPro or Vertical IQ sends only a company's legal name, website domain, city, state and NAICS code. Member numbers, tax IDs, account and loan numbers, balances, Tableau facts, deal data and notes are never sent: the query is built by one function (`companyQuery` in `src/enrichment/query.ts`) that reads only those five company fields. An industry lookup at Vertical IQ sends the NAICS code alone (logged with no company). A people lookup at Apollo sends only Apollo's own organization id and the ids of the people it found (logged as `organization_id` and `person_ids`); no name, number or note goes with them. Of what comes back it keeps only a person's name, title, LinkedIn URL, city, state and a verified work email; each value is screened, and personal emails are not requested. Every outbound lookup is logged in `enrichment_lookups` with the provider, the company, who started it and the exact field names and values sent. The request goes over https only (a localhost address may use http in tests), is never redirected, waits at most 30 seconds and reads at most 5 MB. An error is told as a fixed sentence and never quotes the response. Text that comes back is screened by the same detector as any import: a value that looks like an account, routing or Social Security number is not stored, and the lookup's log line says how many were dropped. Provider keys live only in environment variables. See `docs/enrichment.md`.

## Tableau keys

A Tableau feed may be keyed by a tax ID or an account or loan number. These are never stored: the CRM keeps an HMAC-SHA256 fingerprint (secret `CRM_FINGERPRINT_SECRET`) and the last four digits, and pages show only the last four. Kept report columns, and the key, manager and link columns of a plain-key feed, are refused when the feed is saved if their header looks sensitive. A key or manager cell that looks sensitive refuses its row, and a text cell that looks sensitive, or a number or money cell that is a bare 9-digit or 12 to 17 digit integer, is dropped; each is counted as a row error and never quoted. Manager mappings and filter values are screened like any typed text. Rotating the secret means the links learned from a link column are relearned on the next sync. See `docs/tableau.md`.
