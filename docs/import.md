# CSV import

Companies, contacts, deals (HubSpot exports) and memberships and loans (a core extract) load from CSV files on the command line. Real files stay outside Git; the command reads the path it is given and writes only to the database and to the ignored `data/imports/`.

## Running it

```
npm run import -- --system hubspot|core --kind companies|contacts|memberships|deals|loans --file <path> [--commit] --actor <user id or Entra object id>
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
| companies   | Record ID, Company name, Domain, Phone, City, State, Postal code, Industry, Annual revenue, Number of employees, Company owner email                       | Owner is set when the email is an active user; otherwise a warning.                                                                                         |
| contacts    | Record ID, First name, Last name, Email, Phone, Job title, Associated company record ID                                                                    | Linked to the imported company when there is one; otherwise a warning.                                                                                      |
| deals       | Record ID, Deal name, Pipeline, Deal stage, Amount, Close date, Associated company record ID, Associated contact record IDs, Deal owner email              | Pipeline and stage are matched by name; unknown names are errors. Product is `other`, origin `import`. Every associated contact goes on the deal with role Other; the first is the primary contact. A Won stage wins the deal; Lost stages are an error. |
| memberships | member_number, holder_type (company or person), holder_name, opened_on, closed_on, branch_code                                                             | The holder is found by exact normalized name; none or several is an error. The branch code is matched to a branch name.                                     |
| loans       | loan_number, borrower_member_number or borrower_name, original_amount, balance, rate, maturity, status, closed_on, officer_email                            | Status `active` means booked; closed statuses need closed_on. Product is `other`. Officer defaults to the admin.                                            |

Money becomes integer cents, rates basis points, dates ISO (`YYYY-MM-DD`, a timestamp, or `M/D/YYYY`).

## Source records and re-runs

Each row writes a `source_records` row first (batch, system, file name, locator `row N`, key `<type>:<source id>`, SHA-256 of the row, the row as JSON payload) and the created record points back to it. A row whose system, key and hash already exist is skipped as already imported. A key that exists with different content is an error: updates are not applied.

## Duplicates and sensitive columns

A row whose normalized company name or email matches an existing record, or an earlier row of the same file, is still created as its own record. It is listed under duplicates with the existing record ids and the earlier row numbers so a person can review it on `/companies/duplicates`. Nothing is merged.

Only the key column and the mapped columns are read, hashed and stored (in `source_records.payload` and the report). Every other column is dropped and named under `droppedColumns`; the admin page marks the ones whose header looks like an SSN, TIN, tax ID, account number or routing number.

A quote opens a quoted field only at the start of a field; elsewhere it is literal text. Text after a closing quote, or a row whose cell count differs from the header, is a row error.

## Admin pages

`/admin/imports` (admin only) lists batches with status, counts and who ran them. `/admin/imports/:id` shows the summary as tables: counts, duplicates, errors, warnings and dropped columns. There is no upload form.
