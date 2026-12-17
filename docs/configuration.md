# Configuration

What admins change in the app, with no code change. Every change is a command with an audit entry and a version.

## Choice lists

Settings, Choice lists (admins only) shows an index of jump links and one folded section per list (the one named by `?open=<list anchor>` starts open, and a save returns with it open): company types, roles at a company, deal roles, product families, lost reasons, referral source kinds, task types, call outcomes, payment frequencies, deal folder subfolders (the subfolders "Create deal folder" makes and the deal checklist, see `docs/files.md`) tickler kinds (see `docs/loans.md`), collateral types, relationship tiers and relationship team roles (on loans and on deal loan terms; the concentration report groups by them; tiers and roles, see `docs/directory.md`), and competing lenders (which lender a member chose when a deal was lost with "Chose another lender"; seeded with Another bank, Another credit union, Online lender and Other; the Conversion report counts lost deals by them, see `docs/deals.md`). Each value shows its label, the stored key (behind a small "Technical name" fold) and buttons to Rename, move Up or Down, and Archive. An Add form at the foot of each card appends a value.

Storage is the `choice_values` table (migration 0013): `list`, `value` (the stored key), `label`, `position`, `locked`, `archived_at`, `version`. `UNIQUE (list, value)`. The migration seeds every list from the constants in `src/domain/vocab.ts`; those constants remain the seed and the fallback for a database without rows. Choice custom fields keep their options in this table too, under the list name `custom:<object>:<key>`; the `choice.*` commands accept those names once the field exists.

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
- Product families: Other.
- Lost reasons: all six (concept intake maps its reasons onto them).
- Referral source kinds: Website, Event, Campaign (no thank-you task is made for them).
- Task types: Call, Email, Follow-up (the task page offers to log them as activities; follow-up is also the thank-you and intake task), Thank the referrer, Other (the default).
- Call outcomes: Connected (the demo data).
- Payment frequencies: Monthly (the demo data). No code calculates from frequencies.
- Tickler kinds: Other.
- Collateral types: Other.
- Competing lenders: Other.

### Vendor and broker
"Broker" and "Borrower" are deal roles. "Vendor" is a company type: of the two company-side lists, the company type is the field a company itself carries, while "roles at a company" describes a person's role at a company. A company's type is a single choice, so a vendor is not also marked LLC; vendor relationships (categories, status, review date) are a separate record described in [vendors](vendors.md), with their own choice list "Vendor categories".

## Relationship tiers

Settings, Relationship tiers (`/admin/relationship-tiers`, admins) sets for each active tier the number of days a company of that tier may go without a call, meeting or email (`relationshipTier.setCadence`). The tiers themselves are the "Relationship tiers" choice list. Today, the digest and the Companies "Due for a touch" filter read these cadences.

## Products

Settings, Products (`/admin/products`; managers and admins change it; only admins see the link to edit the families) is the product catalog every deal names. Products are grouped in one card per family, in the order of the Product families choice list; each row shows the product, the pipeline its deals live in, what the deal amount means and whether it is lending, with Edit, Up and Down (within its family), Archive (its confirmation counts the open deals that use the product; they keep it) or Restore. An Add form at the foot adds one. Settings, Pipelines lists each pipeline's products with a link here.

Storage is `products` (migration 0059): `key` (unique, made once from the first label, never changed; deals, loans, goals and custom-field limits store it), `label`, `family` (a key of the `product_family` choice list), `pipeline_id`, `amount_meaning` (`loan_amount`, `expected_balance`, `annual_volume` or `annual_fees`), `is_lending`, `position`, `locked`, `archived_at`, `version`. The choice helpers read the `product` list from this table, so `labelOf(PRODUCTS, key)`, pickers and the archived-value rules work as for any choice list, and old records keep showing an archived product's label.

Seed, by family: SBA lending (SBA 7(a), SBA 504, SBA Express; SBA lending pipeline); Commercial real estate (Owner-occupied commercial real estate, Investment real estate, Construction) and Conventional lending (Conventional line of credit, Working capital loan, Equipment loan, Term loan, Vehicle or fleet loan), in Commercial lending; Cards (Business credit card) and Merchant services (Merchant processing), in Cards and merchant services; Deposits (Operating deposits, Savings or money market, Certificates of deposit) and Treasury and cash management (Cash management services, Payroll services), in Deposits and treasury; Other (Other lending in Commercial lending, Other service in Deposits and treasury). The migration kept every key of the old `product` choice list (with its archived state) and every key a deal, loan or goal held; a key no list had is kept archived.

Commands (managers and admins, versioned and audited): `product.create` (label, family, pipeline, amount meaning, lending; the key is a slug of the label, and a repeat is refused with 409), `product.update` (the same fields), `product.move` (up or down among active products of its family), `product.archive`, `product.restore` (last in the catalog). Term loan, SBA 7(a) and Operating deposits are concept intake's defaults by track: they can be edited but not archived or moved to another pipeline.

What the catalog drives:
- A deal's product must be one of its pipeline's (`deal.create`, and `deal.update` when the product changes; a plain 400 names the product's pipeline). A deal keeps its product if the product later moves pipeline. Imported deals keep whatever the source system had. Concept intake takes the case's product only when it belongs to the track's pipeline, else the track's default.
- Deal forms offer only the pipeline's active products; the deal amount is labelled by its meaning; loan terms show only for a lending product (or a deal that already holds terms); only a lending product's win offers **Add the booked loan**.
- An import matches a product by key, label or a label that slugs to the key, so "Line of credit" still finds `line_of_credit`.

## Pipelines

Settings, Pipelines (managers and admins change it). A pipeline is a product pipeline or a relationship pipeline (**Kind** on the New pipeline form): a relationship pipeline holds each company once, with no product, and its card says so in place of the product list; its stage rules offer no loan-term fields and no product limit (see [deals](deals.md#relationship-pipelines)). Product pickers and the product catalog offer product pipelines only. Each pipeline card has a **Fields** fold: `pipeline.hideFields` (id, hidden keys) sets which optional built-in deal fields the pipeline hides (`pipelines.hidden_fields`, migration 0065): referral source (with referred on), requested amount (the new deal form's amount), loan terms (also hidden for non-lending products as before), expected close, primary contact and next step. Hidden fields leave the new deal form, the edit form (which carries their stored values in hidden inputs, or leaves them out so they are kept) and the deal summary; values stay stored, in audit history and in the deals CSV. Hiding a field that a stage of the same pipeline requires is refused with a sentence naming the stage. A relationship pipeline does not offer requested amount or loan terms (its deals have neither, and the command refuses them). The fold also lists the custom deal fields limited to the pipeline. Stages carry rules: fields required before a deal enters, days before stuck and guidance (see [deals](deals.md#stage-rules)), and task templates that open tasks on every deal entering them (see [deals](deals.md#stage-tasks)). Commands `pipeline.create` (name: a pipeline starts with built-in Lead, Won and Lost stages, then stages are added as before), `pipeline.rename` and `pipeline.archive`. Archiving is refused while the pipeline has open deals, with the count in the message, and for the three pipelines concept intake files into (Commercial lending, SBA lending, Deposits and treasury). A fourth seeded pipeline, Cards and merchant services (Lead, Discovery, Proposal, Onboarding, Active, Lost), holds card and merchant deals, and a fifth, Relationships (Target, Contacted, Discovery, Proposing, Banking with us, Not now), is a relationship pipeline. Archived pipelines leave boards, pickers and report filters; their deals and history stay.

## Call report templates

Settings, Call report templates (`/admin/call-templates`; admins and managers, like shared email templates) holds outlines for call and meeting notes, such as "Prospect discovery: Business overview, Banking today, Needs, Next step". Each has a name, an outline and an optional call type (a template for annual reviews sets Review). Storage is `call_templates` (migration 0069): `name`, `body`, `call_type`, `archived_at`, `version`; names are unique among active templates, case-insensitively. Commands, all audited and versioned: `callTemplate.create`, `callTemplate.update`, `callTemplate.archive`, `callTemplate.restore`. Archiving takes a template off the log forms and keeps the row. How bankers use them is in [activities](activities.md#call-report-templates-and-call-types).

## Custom fields

Settings, Custom fields (admins only; `customField.*` and `choice.*` are admin-only commands, the routes answer 403 to everyone else, and managers see no link to them: the Settings menu, the Settings index and a pipeline's Fields fold leave it out) shows one card per record type: contacts, companies, deals, loans and referral sources. Each field shows its label, kind, stored key and buttons to Rename (label, help text, required flag), move Up or Down, and Archive or Restore. An Add form takes a label, kind, help text and a required flag. A choice field links to its own card on Settings, Choice lists, where its options are added, renamed, moved and archived like any list.

Referral sources are a record type like the others (`object` is `referral_source`). They show "More details" on the referral source page, take the fields on the new source form through the `custom` input of `referralSource.create` (required fields enforced the same way), offer the filter and column flags on the referral sources list and its CSV, appear in the report builder's Referral sources object, and have their own table in Missing required fields (active sources, owner as the source owner).

Kinds: text (200 characters), long text (2000), number (whole or decimal), money (cents), percent (typed as a percent such as 75 or 6.25, up to 1000%; stored in basis points), date (ISO), choice, several choices (`multi_choice`: active options of its own choice list, stored as the keys sorted and comma separated; a record keeps an archived key it already holds), yes or no, and person (an active user). Percent and several choices work in every kind-aware path: record and new-record forms (a multi-select for several choices), list filters (percent as a from and to range in percent; several choices as a picker matching records that hold the chosen option), list columns and CSV exports (labels in stored order, joined by commas; percent as 75.00%), the report builder (percent as a rate column; several choices as label text, filtered with "contains") and CSV import (percent as "51.5%" or "51.5"; labels separated by commas or semicolons).

Built-in fields (migration 0065), for SBA lending deals: SBA guaranty percent (percent), SBA loan number (text), SOP version (text) and 504 debenture amount (money, SBA 504 only); for Deposits and treasury deals: Treasury services (several choices: ACH origination, Positive pay, Remote deposit capture, Wire transfers, Sweep accounts, Lockbox). They are ordinary fields an admin can rename, limit, archive or delete.

Storage (migration 0014): `custom_fields` (`object`, `key` unique per object, `label`, `kind`, `choice_list`, `required`, `position`, `archived_at`, `help_text`, `filterable`, `show_in_list`, `version`) and `custom_values` (`PRIMARY KEY (field_id, record_id)`, `value` as canonical text, `version`). Canonical text is integer cents, an ISO date, `1` or `0`, a user id or a choice key. Clearing a value deletes its row.

Commands:
- Admin only, versioned and audited: `customField.create` (the key is a slug of the label, made once; a choice or several-choices field gets its list), `customField.relabel` (label, help text, required), `customField.move`, `customField.archive` (refused, naming the stage, while a stage rule requires the field), `customField.restore`, `customField.delete`.
- `customField.delete` is allowed only while no record holds a value, no active saved report names the field and no saved view filters on it, and no stage requires it; otherwise a 409 says which and suggests Archive, and the Settings row shows the same sentence in place of the button. It removes the field and its choice list; the audit entry's before image is the whole definition with its choices, so the field can be recreated.
- Admins, managers and bankers: `customValue.set` (field, record, value; versioned per value) and `customValue.setMany` (object, record, list of field, value and the version the form saw). Both validate by kind with plain 400 messages, refuse archived fields, and treat an empty value as clearing. A choice must be active, or already held by the record; a person must be an active user, or already held. `setMany` writes one audit entry and one receipt for the whole form.

Record pages: a "More details" card in the side column of contact, company, deal and loan pages lists the active fields with their values and a "Needed" mark on empty required fields. Any field (every record type) can be placed in a named section ("SBA details", "Treasury setup"; `custom_fields.section`, migration 0065, set on the Add and Rename forms and by `customField.create` and `customField.relabel`; blank means none). The section box suggests the section names that record type already uses (a `<datalist>` per card) and still takes any new name. Fields without a section come first, then each section under its heading, in the order of its first field; the edit form and the new-record forms group their inputs the same way. Up and Down (`customField.move`) move a field within its section, and Settings, Custom fields lists the fields in that order with a "Section:" mark. Writers get a folded form saving every value at once; analysts see the values only. A required field never blocks other edits.

History: a value change is audited on the record (`contact`, `company`, `deal` or `loan`) with images keyed `custom:<field id>`, so the Changes card of contacts, companies and deals reads "Broker license state: TX → OK". Archiving a field removes it from record pages and keeps its values, its history lines and its report column (labelled "(archived)").

Reports: for contacts, companies, deals and loans the report builder lists each custom field as a column, filter, sort and grouping. Choice, yes or no and person fields filter by equals, number, money and date fields by range, and text fields by the new "contains" operator, which also works on built-in text fields.

New records: the new contact, company, deal and loan forms show the active fields with the same widgets as the record page. The values are saved in the same transaction as the record, through the optional `custom` input of `contact.create`, `company.create`, `deal.create` and `loan.create` (a list of field and value). When `custom` is present every required field must be filled, with a plain 400 naming the missing ones, each marked beside its field on the form, and nothing saved; a create without `custom` (CSV import, concept intake, booking a loan from a deal) is not blocked, and the "Missing required fields" report finds those records. The audit entry of the value changes is written with the create.

List pages: two admin flags on a field (columns `filterable` and `show_in_list`, set on the Add and Rename forms and by `customField.create` and `customField.relabel`). A filterable field adds inputs to the filter form of the contacts, companies, deals or loans list: a choice, yes or no or person field is a picker, a text field is "contains", and number, money and date fields are a from and to range. The query parameters are `cf_<field id>` and `cf_<field id>_min` / `_max`. A parameter whose id is not a UUID is refused with a 400; one naming a field that is archived, not filterable or of another type is ignored, and values are always bound parameters, never part of the SQL. A record without a value never matches a filter. A "show in list" field adds a column. The CSV links of every list carry the custom filters, and the CSV exports of contacts, companies, deals, loans and referral sources end with the "show in list" columns, formatted as on the list.

Report: Reports, Missing required fields has one table for each record type with the open records (not archived; deals open; loans pending or booked) that lack a value for any required active field that applies to them (a field limited to some products is asked only of deals with those products): record link, owner and the missing labels. Bankers see records they own (the loan officer for loans); managers, admins and analysts see all.

CSV import: a column whose header matches an active field's label or key (case-insensitive, and not a built-in column) fills that field on the new record for company, contact, deal and loan files. Money reads as dollars, choices by label or key, people by email or name. A bad value makes the row an error.

## Email templates

Settings, Email templates (admins and managers) lists the shared templates used on the compose page: name, subject and message, with Edit, Archive and Restore, and an Add form. Merge fields such as `{{contact.first_name}}` are filled when a banker applies a template; the page lists them. Bankers keep their own on My email templates. Storage is `email_templates` (migration 0018); commands `emailTemplate.create`, `emailTemplate.update`, `emailTemplate.archive` and `emailTemplate.restore`, all audited and versioned. Archiving a template keeps the row. See `docs/email.md`.

## Daily digest

The daily digest and the Monday summary (`docs/digest.md`) are sent only when `CRM_MS_SEND=1` and `CRM_MAIL_SYNC=1` with `CRM_AUTH_MODE=entra`. Their links to CRM pages are built from `CRM_PUBLIC_ORIGIN`, which entra mode already requires. Nothing is sent in demo mode.

## Custom fields for some pipelines and products

On a deal field, an admin can choose "Show in pipelines" and "Show for products" when adding or renaming it (several of each; none chosen means all). A deal must match both limits, so "SBA lending · SBA 504" means SBA 504 deals in the SBA lending pipeline. Each deal field's row on Settings, Custom fields shows where it appears ("Shows on: SBA lending · SBA 7(a), SBA 504", or "All deals"), and form labels say "(SBA lending only)". Deal forms, the deal page's More details, required checks on create and the Missing required fields report use the deal's pipeline and product. The new-deal form shows only the fields for the chosen pipeline and product: changing either and pressing "Show products and fields for this choice" redraws the form through a plain GET. Values for fields that do not apply are not saved on create, and such fields are not required. Values already stored stay when a deal changes product or pipeline: More details lists them in a folded "Other saved fields" line with where they apply, and they show again if the deal changes back. The limits are stored in `custom_fields.products` (product keys) and `custom_fields.pipelines` (pipeline ids, migration 0065), comma separated, and apply to deals only. A relationship deal has no product, so a field limited to products never shows on it; limit a field to a relationship pipeline to show it there.

## Enrichment

Apollo, RelPro and Vertical IQ are configured by environment variables read once at startup, never in Settings and never stored in the database. Each has a switch (`CRM_APOLLO=1`, `CRM_RELPRO=1`, `CRM_VIQ=1`); switching one on without its key stops the server with a sentence naming the missing setting.

- Apollo: `CRM_APOLLO_API_KEY`.
- RelPro: `CRM_RELPRO_API_KEY` and `CRM_RELPRO_BASE_URL` (https). Its field mapping, `src/enrichment/relpro-map.ts`, is filled in from the vendor's documentation; until then `CRM_RELPRO=1` stops the server.
- Vertical IQ: `CRM_VIQ_API_KEY` and `CRM_VIQ_BASE_URL` (https), with `src/enrichment/viq-map.ts`, the same way.
- `CRM_<P>_MONTHLY_CAP` (`CRM_APOLLO_MONTHLY_CAP`, `CRM_RELPRO_MONTHLY_CAP`, `CRM_VIQ_MONTHLY_CAP`): units a month; a lookup that would pass it is refused. Apollo defaults to 500, the others to 0, which means no cap.
- `CRM_VIQ_WEEKLY`: the weekly refresh of Vertical IQ's industry content for every NAICS code in use sends no client data, so it is on whenever Vertical IQ is. `CRM_VIQ_WEEKLY=0` turns it off; managers and admins can still press Refresh industry.
- `CRM_<P>_RETAIN_DAYS`: how long provider data is kept, default 365. The daily housekeeping deletes older facts and their source records, except a value a banker accepted into the company.

Settings, Enrichment (admins) shows each provider's state, whether its key is set (never the key), this month's use and the last 50 lookups. See `docs/enrichment.md`.

## Tableau

The connection to Tableau is configured by environment variables, not in Settings: `CRM_TABLEAU=1`, `CRM_TABLEAU_URL` (https, except localhost; only its origin is used, and a username or password in it is refused), `CRM_TABLEAU_SITE` (the site's content URL, empty for the default site on Tableau Server), `CRM_TABLEAU_TOKEN_NAME`, `CRM_TABLEAU_TOKEN_SECRET`, and optionally `CRM_TABLEAU_API_VERSION` (default 3.19, which both Tableau Server 2023.1 and later and Tableau Cloud accept). `CRM_FINGERPRINT_SECRET` (at least 32 characters; required in production, with Entra sign-in, on a public address, or when `CRM_TABLEAU=1` runs against a real server) keys the fingerprints of tax IDs and account numbers. `CRM_TABLEAU_STALE_DAYS` (default 30) is how many days a report row that left a feed stays, stale and hidden, before the daily housekeeping deletes it. Admins choose the feeds in Settings, Tableau. See `docs/tableau.md`.

## Concentration limits

Settings, Concentration limits (`/admin/concentration`; managers and admins, 403 for bankers and analysts; in the Settings menu for both, and the Concentration report's **Set limits** button opens it) lists every product family, NAICS sector and collateral type with its current limit and a form to set it in dollars; saving an empty amount removes the limit. Each save ends with "Saved." Stored in `concentration_limits` (migration 0066: dimension `family`, `industry` or `collateral`, the row's key, `limit_cents`, versioned, unique per dimension and key); written by `concentrationLimit.set` (managers and admins; audited with the actor and role as `concentration_limit`; a stored limit needs its version, a new one none). A removed limit keeps its row with no amount, so the audit log holds its history. The [concentration report](reports.md) shows and flags against them.

## Loan settings

Settings, Loan settings (`/admin/loans`; managers and admins) sets how far ahead Today warns about loans maturing with no renewal started: 60 to 365 days, default 120. Stored in `loan_settings` (one row, versioned), changed by `loanSettings.update`.
