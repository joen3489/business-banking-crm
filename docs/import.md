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
| deals       | Record ID, Deal name, Pipeline, Deal stage, Amount, Close date, Associated company record ID, Associated contact record IDs, Deal owner email              | Pipeline and stage are matched by name; unknown names are errors. Optional `Product` and `Closed lost reason` columns go through the mappings below; with no product the deal is `other`. Origin is `import`. Every associated contact goes on the deal with role Other, never merged on a shared email or name; the first is the primary contact. A Won stage wins the deal; a Lost stage loses it with the mapped reason (a missing reason is a row error), keeping the HubSpot text as the lost detail. |
| memberships | member_number, holder_type (company or person), holder_name, opened_on, closed_on, branch_code                                                             | The holder is found by exact normalized name; none or several is an error. The branch code is matched to a branch name.                                     |
| loans       | loan_number, borrower_member_number or borrower_name, original_amount, balance, rate, maturity, status, closed_on, officer_email                            | Status `active` means booked; closed statuses need closed_on. An optional `product` column goes through the product mapping, otherwise `other`. Officer defaults to the admin. A borrower name that matches exactly one company (normalized) links it; no match or several matches import the loan with the borrower not linked, with a warning in the report. No company is created and none is guessed.                                            |

Money becomes integer cents, rates basis points, dates ISO (`YYYY-MM-DD`, a timestamp, or `M/D/YYYY`).

## Source records and re-runs

Each row writes a `source_records` row first (batch, system, file name, locator `row N`, key `<type>:<source id>`, SHA-256 of the row, the row as JSON payload) and the created record points back to it. A row whose system, key and hash match the latest stored version is skipped as already imported.

### Changed rows

A key that exists with different content is a changed row. The dry run lists it on the batch page under "Changed since the last import" with each field's last-imported value, the new value and the value in the CRM now. A commit applies it through `import.update`, which runs the ordinary update command (versioned, audited as the import actor) and stores the new row as another `source_records` version.

- Applied fields: companies (name, domain, phone, city, state, postal code, industry, revenue, employees), contacts (first name, last name, job title), deals (name, amount, close date, product) and loans (balance, rate, maturity, product). Another changed column is reported as a warning and left alone: owners, stages, links, emails and phone numbers of contacts.
- A field is applied only when the CRM still holds the value from the last import. If a person changed it, the whole row is held back and listed under "CRM edits kept"; the row stays changed on later runs. `--overwrite-crm-edits` applies such rows anyway for that run.
- A closed loan or deal cannot be updated; that row is an error.

### Mappings

Admins keep three mapping lists on `/admin/imports`: lost reasons, products and owners. Each maps a source value (case and spacing ignored) to a CRM lost reason, a CRM product or an active user (`importMapping.set` and `importMapping.remove`, admin only).

- A lost reason or product that is neither mapped nor already the name of a CRM choice stops the run before any row is read. The batch page lists each value with its rows, and the run is an error. Map them and run again. Lost reasons record the member's outcome, never a credit decision.
- An owner value (the owner column may hold an email, a HubSpot owner id or a name) is looked up in the owner mapping, then as an active user's email. No match assigns the record to the importing admin and adds a warning. Users are never created.

## Duplicates and sensitive columns

A row whose normalized company name or email matches an existing record, or an earlier row of the same file, is still created as its own record. It is listed under duplicates with the existing record ids and the earlier row numbers so a person can review it on `/companies/duplicates`. Nothing is merged.

Only the key column and the mapped columns are read, hashed and stored (in `source_records.payload` and the report). Every other column is dropped and named under `droppedColumns`; the admin page marks the ones whose header looks like an SSN, TIN, tax ID, account number or routing number.

A quote opens a quoted field only at the start of a field; elsewhere it is literal text. Text after a closing quote, or a row whose cell count differs from the header, is a row error.

## Admin pages

`/admin/imports` (admin only) lists batches with status, counts and who ran them. `/admin/imports/:id` shows the summary as tables: counts, changed rows, kept CRM edits, unmapped values, duplicates, errors, warnings and dropped columns. The page also holds the mapping lists. There is no upload form.
