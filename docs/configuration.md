# Configuration

What admins change in the app, with no code change. Every change is a command with an audit entry and a version.

## Choice lists

Settings, Choice lists (admins only) shows one card per list: company types, roles at a company, deal roles, products, lost reasons, referral source kinds, task types, call outcomes and payment frequencies. Each value shows its label, the stored key and buttons to Rename, move Up or Down, and Archive. An Add form at the foot of each card appends a value.

Storage is the `choice_values` table (migration 0013): `list`, `value` (the stored key), `label`, `position`, `locked`, `archived_at`, `version`. `UNIQUE (list, value)`. The migration seeds every list from the constants in `src/domain/vocab.ts`; those constants remain the seed and the fallback for a database without rows. Custom fields will reuse this table for their choice options.

Commands (admin only):
- `choice.add` (list, label): the key is a slug of the label, made once and never changed by a rename. The value goes last. A label that makes an existing key is refused; if that value is archived the message says to restore it.
- `choice.relabel` (id, label): changes only the label; records keep the key.
- `choice.move` (id, direction): swaps with the neighbouring active value.
- `choice.archive` (id): hides the value. Refused for locked values.
- `choice.restore` (id): makes an archived value active again, last in the list.

### What archiving does
- Pickers and filters offer active values in position order.
- A command refuses an archived value on a new record or a changed field with a plain message. An update that leaves a field at the archived value it already holds is accepted, so old records stay editable. The gateway checks this after the handler runs: an archived value passes validation only if the record, as it was before the change, already holds it.
- Old records, lists and reports keep showing the value's label. In an edit form's picker, the record's own archived value is listed as "(archived)".
- Nothing is deleted, so no stored value ever becomes unreadable.

### Reading the lists
`vocabOptions`, `labelOf` and `vocabField` keep their names and read `choice_values` through a small per-process cache (`src/domain/choices.ts`). The cache is per database, cleared by the choice commands and after any rolled-back command. The app and the command gateway tell the helpers which database to read.

### Locked values
The code names these values, so they can be renamed and moved but not archived:
- Company types: LLC, S corporation, C corporation, Partnership, Sole proprietor, Nonprofit, Other (concept intake maps what a member writes onto them).
- Roles at a company: Employee (the form default), Other (concept intake).
- Deal roles: Decision maker (concept intake and the default primary contact role).
- Products: Term loan, SBA 7(a), Deposits (concept intake's default by track).
- Lost reasons: all six (concept intake maps its reasons onto them).
- Referral source kinds: Website, Event, Campaign (no thank-you task is made for them).
- Task types: Call, Email, Follow-up (the task page offers to log them as activities; follow-up is also the thank-you and intake task), Thank the referrer, Other (the default).
- Call outcomes: Connected (the demo data).
- Payment frequencies: Monthly (the demo data). No code calculates from frequencies.

### Vendor and broker
"Broker" and "Borrower" are deal roles. "Vendor" is a company type: of the two company-side lists, the company type is the field a company itself carries, while "roles at a company" describes a person's role at a company. A company's type is a single choice, so a vendor is not also marked LLC; prospecting (P4) adds vendor relationships as a separate field.

## Pipelines

Settings, Pipelines (admins and managers). Commands `pipeline.create` (name: a pipeline starts with built-in Lead, Won and Lost stages, then stages are added as before), `pipeline.rename` and `pipeline.archive`. Archiving is refused while the pipeline has open deals, with the count in the message, and for the three pipelines concept intake files into (Commercial lending, SBA lending, Deposits and treasury). Archived pipelines leave boards, pickers and report filters; their deals and history stay.
