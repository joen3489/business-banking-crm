# CSV import

Companies, contacts, deals (HubSpot exports) and memberships and loans (a core extract) load from CSV files on the command line. Real files stay outside Git; the command reads the path it is given and writes only to the database and to the ignored `data/imports/`.

## Running it

```
npm run import -- --system hubspot|core --kind companies|contacts|memberships|deals|loans --file <path> [--commit] [--overwrite-crm-edits] --actor <user id or Entra object id>
```

- `hubspot` covers companies, contacts and deals; `core` covers memberships and loans.
- The actor must be an active admin. Commands run as `import:<admin id>`, so the audit log and `created_by` show an import, and only an import actor may set `sourceRecordId`.
- Without `--commit` it is a dry run. It runs every row through the real commands inside a transaction, then rolls everything back. What remains is one `import_batches` row (status `dry_run`, summary JSON) and the report `data/imports/<batch id>.json` (summary plus the outcome of each row).
- With `--commit` the same run is kept in one transaction per file, and the batch becomes `committed`. If any row has an error nothing is kept and the batch is `failed`; fix the file and run again. Exit code is 1 when there are errors.
- Order matters for links: companies, then contacts, then deals (they find companies and contacts by the HubSpot record ID imported earlier); memberships, then loans.

## What each row becomes

Each kind has one mapping table in `src/import/mappings.ts` (source column, field, parser) and one resolver in `src/import/resolve.ts` (names and source keys to record ids). Every row calls the single command `import.row` (admin only), which runs the ordinary commands (`company.create`, `contact.create`, `membership.open`, `deal.create`, `loan.create` and the follow-ups below) and then links the new record to its `source_records` row.

| Kind        | Source columns                                                                                                                                             | Notes                                                                                                                                                       |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| companies   | Record ID, Company name, Domain, Phone, City, State, Postal code, Industry, Annual revenue, Number of employees, Company owner email                       | Owner is set from the owner mapping or an active user's email; otherwise the importing admin, with a warning.                                                                                         |
| contacts    | Record ID, First name, Last name, Email, Phone, Job title, Associated company record ID                                                                    | Linked to the imported company when there is one; otherwise a warning.                                                                                      |
| deals       | Record ID, Deal name, Pipeline, Deal stage, Amount, Close date, Associated company record ID, Associated contact record IDs, Deal owner email              | Pipeline and stage are matched by name; unknown names are errors. Optional `Product`, `Closed lost reason`, `Contact association labels` and `Referral source` columns are read too. The labels line up with the contact record IDs by position (separated by `;`) and go through the deal contact role mapping, or a role of the same name; an unmapped label gives role Other with a warning. The referral source must match exactly one active referral source by name (case ignored), otherwise the deal has none and the row warns; a won deal then opens the referral thank-you task as usual. The remaining columns go through the mappings below; with no product the deal is `other`. Origin is `import`. Every associated contact goes on the deal with its mapped role (Other by default), never merged on a shared email or name; the first is the primary contact. A Won stage wins the deal; a Lost stage loses it with the mapped reason (a missing reason is a row error), the HubSpot text stays in the source record and is not copied to the lost detail. |
| memberships | member_number, holder_type (company or person), holder_name, opened_on, closed_on, branch_code                                                             | The holder is found by exact normalized name; none or several is an error. The branch code is matched to a branch name.                                     |
| loans       | loan_number, borrower_member_number or borrower_name, original_amount, balance, rate, maturity, status, closed_on, officer_email                            | Status `active` means booked; closed statuses need closed_on. An optional `product` column goes through the product mapping, otherwise `other`. Officer defaults to the admin. A borrower name that matches exactly one company (normalized) links it; no match or several matches import the loan with the borrower not linked, with a warning in the report. No company is created and none is guessed.                                            |

Money becomes integer cents, rates basis points, dates ISO (`YYYY-MM-DD`, a timestamp, or `M/D/YYYY`).

## Source records and re-runs

Each row writes a `source_records` row first (batch, system, file name, locator `row N`, key `<type>:<source id>`, SHA-256 of the row, the row as JSON payload) and the created record points back to it. A row whose system, key and hash match the latest stored version is skipped as already imported.

### Changed rows

A key that exists with different content is a changed row. The dry run lists it on the batch page under "Changed since the last import" with each field's last-imported value, the new value and the value in the CRM now. A commit applies it through `import.update`, which runs the ordinary update command (versioned, audited as the import actor) and stores the new row as another `source_records` version.

- Applied fields: companies (name, domain, phone, city, state, postal code, industry, revenue, employees, owner), contacts (first name, last name, job title, email, phone, company link), deals (name, amount, close date, product, referral source, owner, stage, associated contacts) and loans (balance, rate, maturity, product). Another changed column (a pipeline, a company link on a deal) is reported as a warning and left alone.
- Owners go through the owner mapping and `company.setOwner` or `deal.setOwner`; an owner value that matches no user leaves the owner as it is, with a warning.
- A stage change on an open deal runs `deal.move`; a Won stage runs `deal.win` and a Lost stage runs `deal.lose` with the mapped lost reason, so a won deal with a referral source opens its thank-you task. A deal that is closed in the CRM, or in another pipeline, keeps its stage with a warning.
- A changed contact email or phone is added as a new contact method and made primary (`contactMethod.add`, `contactMethod.makePrimary`); the old one stays. A changed company record ID adds the missing link to that company with role Other; links are never removed. Contacts newly associated with a deal are added to it; none is removed.
- A changed row whose CRM values already match, or whose differences are only in columns a re-import does not apply, stores its new version without a change (`matched` in the summary) and stops showing as changed. A row held back for CRM edits is not stored.
- A field is applied only when the CRM still holds the value from the last import. If a person changed it, the whole row is held back and listed under "CRM edits kept"; the row stays changed on later runs. `--overwrite-crm-edits` applies such rows anyway for that run.
- A closed loan or deal cannot be updated; that row is an error.

### Mappings

Admins keep four mapping lists on `/admin/imports`: lost reasons, products, owners and deal contact roles. Each maps a source value (case and spacing ignored) to a CRM lost reason, a CRM product, an active user or a deal role (`importMapping.set` and `importMapping.remove`, admin only).

- A fourth list, deal contact roles, maps HubSpot association labels to deal roles (see deals above).
- A lost reason or product that is neither mapped nor already the name of a CRM choice stops the run before any row is read. The batch page lists each value with its rows, and the run is an error. Map them and run again. Lost reasons record the member's outcome, never a credit decision.
- An owner value (the owner column may hold an email, a HubSpot owner id or a name) is looked up in the owner mapping, then as an active user's email. No match assigns the record to the importing admin and adds a warning. Users are never created.

## Prospect lists

```
npm run import -- prospects <list name> <path> --as <owner email> --actor <admin> [--commit]
```

Columns: `Company name` (required), `Contact name` and `Contact email` (optional; an email needs a name). Others are dropped and listed. The list belongs to the user with the `--as` email (an active admin, manager or banker) and is created through `prospectList.create` when that user has no active list of the name; an archived list of that name is an error. Each row:

- A company is matched by normalized name only when exactly one company has it; none or several creates a new company, linked to its `source_records` row through `import.row`. Companies are never merged.
- A contact is matched by email when one is given, otherwise by normalized name, only when exactly one contact has it; otherwise a new contact is created at the company. The row adds the contact to the list, or the company when there is no contact (`prospectEntry.add`). A record already on the list is counted as already on the list.
- Like other imports it is a dry run unless `--commit` is given, runs in one transaction, keeps nothing when any row has an error, and writes a batch and a report. The summary counts companies and contacts created and matched, entries added and records already on the list.

## Duplicates and sensitive columns

A row whose normalized company name or email matches an existing record, or an earlier row of the same file, is still created as its own record. It is listed under duplicates with the existing record ids and the earlier row numbers so a person can review it on `/companies/duplicates`. Nothing is merged.

Only the key column and the mapped columns are read, hashed and stored (in `source_records.payload` and the report). Every other column is dropped and named under `droppedColumns`; the admin page marks the ones whose header looks like an SSN, TIN, tax ID, account number or routing number.

A quote opens a quoted field only at the start of a field; elsewhere it is literal text. Text after a closing quote, or a row whose cell count differs from the header, is a row error.

## Admin pages

`/admin/imports` (admin only) lists batches with status, counts and who ran them. `/admin/imports/:id` shows the summary as tables: counts, changed rows, kept CRM edits, unmapped values, duplicates, errors, warnings and dropped columns. The page also holds the mapping lists. There is no upload form.

## Teams

An import runs as an `import:` actor with every unit in sight, so a row for a deal in any team is found and updated. Created work is placed by the stamping triggers: a deal with an owner in the file takes that owner's unit, one without lands in the root. Custom values written for a deal or loan follow it; saving a value for a record the actor cannot see is refused like a missing record (404). See `docs/teams.md`.

## Tableau

Tableau syncs are not listed under imports. An import row that sets the owner of a company whose manager comes from Tableau is a row error. See `docs/tableau.md`.
