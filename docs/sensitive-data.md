# Sensitive data

The CRM never stores account or routing numbers, Social Security numbers or a full date of birth in any text a person types. The same detector (`sensitiveReason` in `src/domain/sensitive.ts`) screens mail, calendar events and every command.

## What is refused, and where

`screenInput` (`src/commands/screen.ts`) runs for every command after its input is parsed and before anything is written. Every text value in the input is checked, nested values included. A hit answers 400 with a plain message, for example "Notes: This looks like a Social Security number. Remove it; the CRM never stores it.", and nothing is stored.

This covers every free-text field of every command, among them:

- Activities: subject and body of notes, calls and meetings, on create and update; file activity names.
- Tasks: title and notes. The note written when a task is completed copies text that was already screened.
- Companies, contacts, deals, loans, referral sources, vendors and their reviews and contacts: names, notes, descriptions, purpose, collateral, lost detail and similar fields.
- Custom field text values, on a record form and through `customValue.set`.
- Prospect lists and entry notes.
- Email templates and sequence steps: subject and body.
- Reports, pipeline and choice labels, holidays and unit names.

Not screened by this check: identifiers (any field whose name ends in `Id` or `Ids`, `email`, `Url`, `loanNumber`) and the mail, calendar and email commands, which run their own screen. Mail and calendar items that fail it are skipped and counted; a sent email that fails it is refused. A sequence message whose merged text fails it stops the enrollment with reason `sensitive`. Record ids pasted into text are ignored.

An import row with such text is a row error and the row is not stored. Loan numbers like `DL-1002`, amounts, 10 and 11 digit phone numbers, ZIP codes and dates without birth wording pass. The exact rules are in [mail](mail.md).

## Redacting a field

Text stored before the screen existed, or text that got through, can be removed by an administrator. The command `record.redact { recordType, recordId, field, reason }` (admin only) works in one transaction:

1. It replaces the field on the live row with `[redacted]` and raises the row's version.
2. It replaces that field in the before and after snapshot of every `audit_log` entry of the record.
3. It writes its own audit entry: who, when, the record, the field name and the reason. The removed text is never copied anywhere.

Record types and fields: `activity` (subject, body), `task` (title, notes), `deal` (name, lost detail), `company` (notes, DBA name), `contact` (notes, title), `loan` (notes, collateral), and `custom_value` (`recordId` is the record holding the value, `field` the custom field id). Redaction does not unhide an activity, and a hidden activity stays hidden.

Redaction replaces text on that record only. A copy elsewhere (an activity logged from a task's completion, for instance) is redacted separately.

In the app, admins see a folded "Redact a field" form on an activity and on the Changes panel of a company, contact or deal: pick the field, give a reason.

## What an examiner sees

`audit_log` stays append-only. A database trigger refuses every UPDATE and DELETE except one: rewriting `before_json` and `after_json` of an entry of a record while an unapplied row for that record exists in `audit_redactions`. The command writes that row and marks it applied in the same transaction, so no redaction can stay open. `audit_redactions` also refuses deletes and any update other than marking a row applied. After a redaction the history shows `[redacted]` where the text was, the redaction entry names the administrator, time, field and reason, and `audit_redactions` keeps one row per redaction.
