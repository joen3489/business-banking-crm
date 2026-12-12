# Directory: companies and contacts

Companies, the people at them, and how to reach those people. Tables: `companies`, `contacts`, `contact_methods`, `company_contacts` (migration `0003_directory.sql`).

## Commands

All writes need admin, manager or banker; analysts read only. Updates take `expectedVersion` and return 409 when stale.

- `company.create`, `company.update`: legal name, DBA, entity type (choice list), NAICS, industry, revenue (cents), employees, website, phone, address, branch, notes. `name_normalized` is always computed with `normalizeName`. `lifecycle` is never written here; membership commands own it. A banker who creates a record becomes its owner; others leave it unowned.
- `contact.create`, `contact.update`: first and last name (one is required), title, notes. `contact.create` may also take a first email, a first phone, and a company with a role, all in one transaction.
- `company.setOwner`, `contact.setOwner`: managers and admins assign anyone or clear the owner; a banker may only take a record that has no owner, for themselves.
- `company.archive`, `company.restore`, `contact.archive`, `contact.restore`: archived records leave lists and duplicate checks; nothing is deleted.
- `contactMethod.add`, `.update`, `.remove`, `.makePrimary`: emails (validated) and phones, stored with a normalized value. The first of a kind is primary; at most one primary per contact and kind; removing the primary promotes the oldest remaining one. The same value twice on one contact is a 409.
- `companyContact.add`, `.update`, `.end`: a contact's role at a company (choice list), optional ownership in basis points, start date; `.end` sets `ended_on`. One current row per company, contact and role.
- `companyRelation.add`, `.update`, `.remove`: a link between two companies in `company_relations` (migration `0056_company_relations.sql`), kind `parent_of` (a is the parent of b), `affiliate`, `common_owner` or `other`, with an optional note. A pair is stored once: the unique index ignores order, `parent_of` keeps the parent first and the other kinds keep the lower id first. A company cannot be related to itself or to a merged company. Updates take `expectedVersion`; all three are audited as `company_relation`.

Duplicates are allowed but never silent: `company.create` refuses with 409 when a non-archived company has the same normalized name, and `contact.create` when a non-archived contact has the same normalized email, unless `confirmDuplicate` is true. Records are never merged automatically; see Merging duplicates.

## Pages

- `/companies`: name, lifecycle, owner, branch, city. Filters: text, owner (including Mine and Unowned), lifecycle, branch, show archived. `/companies.csv` exports the same filtered rows.
- `/companies/new`, `/companies/:id`: under the title is a sticky action bar (Log a call, Add task, New deal, Email when sending is on, Prep; writers only except Prep), then the section bar, then the summary and the `companyPanels` in page order: Timeline, Deals, Loans, Open tasks, People, then membership, Tableau, referral, Files, prospect list, Vendor, the folded Business profile lookup and Changes. The side column has details, owner, edit and archive. A section with nothing in it shows as a one-line row from `emptyRow` in `record-layout.ts`, with its add action folded beside the message. Names in the People table wrap between words, never inside one. A refused duplicate re-renders the form with a "Create anyway" checkbox and a link to the existing company beside Legal name and in the banner.
- Related companies (folded on a phone, under People): the stored links with how they relate (Parent company, Subsidiary, Affiliate, Common owner, Other) and the note, plus companies found because a current contact of this company is also a current owner of another ("Same owner: Jane Doe"; found, never stored, and left out when a stored link already ties the pair). Each row shows the company's relationship total, deposits (the Tableau column marked as deposits) plus booked loan balances, with the two parts under it; a household total line sums this company and the related ones. Companies are shared directory data, so none is hidden; the figures follow the viewer's sight and the loan wall, so work or loan rows in a team the viewer cannot see add nothing. Writers get a "Link a company" form and a folded Edit (relationship, note) and Remove link per stored row; each ends with a "Saved." or "Link removed." notice. Merging company A into B moves A's links to B, keeps one when B already has the same pair, and drops a link between A and B itself; undoing the merge restores them.
- A contact page lists "Other businesses" (folded on a phone): every live company where the contact has a current role, apart from the company in the header, with the role and the relationship total.
- The meeting prep header has a "Related companies" line, with the household total, when the company has any.
- Every current and past person on a company page, and every company on a contact page, has a folded Edit form (role, ownership percent, start date) that posts `companyContact.update`.
- `/contacts.csv` exports the contacts list with its filters (name, title, companies, email, phone, owner, archived), ignoring paging; the list has a CSV button.
- The membership panel on a company or contact collapses to one line, "No membership recorded", with the open form beside it, until a membership exists.
- `/contacts`, `/contacts/new` (`?companyId=` preselects the company), `/contacts/:id`: the header reads the name, then "Owner at <company> (Member)" (the role or title, the company of the person's current role, and that company's membership; a person with no company keeps their own lifecycle tag, a person at a member company shows no Prospect tag); under it a sticky bar with Call (`tel:`), Email (`mailto:`, or the CRM's own Email button when sending is on), Log and Prep for their company. Then the section bar, open tasks, the timeline, companies with roles and an end button, deals, guaranteed loans and the remaining `contactPanels` entries. The side column has the emails and phones as plain links, details, owner, archive, and "Edit contact", which holds the contact fields and the forms to add, edit, make primary, remove and clear a bounce on emails and phones. A refused duplicate email links to the existing contact.

Company and contact pages are the only place that draw `companyPanels` and `contactPanels`. Styles are in `src/http/static/directory.css`.

## Contacts found by Apollo

A contact created by a people lookup (`docs/enrichment.md`) has `found_by = 'apollo'`, who started the lookup, the lookup id, the Apollo person id, and optional LinkedIn URL, city and state (migration `0046_apollo_people.sql`). The list rows, the contact page and the company's people table show the pill "Found by Apollo, not yet met" until `met_at` is set. The Contacts list has a "Found by" filter for Apollo contacts not yet met. The contact page's Found by Apollo card shows who found them, who marked them met and when, and any business purpose with who wrote it and when.

- `contact.markMet` (admins, managers, bankers): sets who and when and removes the pill. A second mark is refused (409).
- `contact.recordBusinessPurpose` (the same roles): a reason of 10 to 500 characters, trimmed and screened like any typed text, kept with who and when. It can be replaced.
- Both refuse a contact Apollo did not find (409) and take the contact's version.
- Possible match: when a person Apollo finds has the work email or Apollo id of an existing contact, that contact's page lists a note with the company and the date. Nothing is created or merged.

## New relationship

`GET /relationships/new` and `POST /relationships` (admins, managers, bankers), linked from the header's New menu and from Today. One form takes a company (pick an existing one, or name a new one; the duplicate check and "Create anyway" are the company form's), a main contact (pick or type, with the role at the company and the role on the deal), an optional second person such as a guarantor or the CPA who referred the client, and an optional deal (pipeline, name, product, amount, expected close, referral source). The main contact's role at the company starts as Owner; the second person's starts empty and saves as Other.

`relationship.create` runs `company.create`, `contact.create` or `companyContact.add`, `deal.create` and `dealContact.add` inside one transaction, so every row has its audit entry and a failure leaves nothing behind. The main contact becomes the deal's primary contact. A picked existing contact who already works at another company (a CPA, an attorney) is added to the deal with their deal role and is not added to this company. A referral source runs `deal.setReferral` in the same transaction (and needs a deal; without one the form answers 400). A new company's relationship manager is the person creating it, for managers and admins as well as bankers; an existing company's is left as it is. The page lands on the deal, or on the company when no deal was asked for.

## Business cards

A scanned card becomes a contact, the event where they were met and a follow-up task: see [business cards](cards.md).

## Team visibility

Companies, contacts and memberships are one shared directory: every list, record page, picker and the member list show them to everyone. Only work is filtered by the viewer's sight (`docs/teams.md`). The last-contact column and the "not contacted" filter count only activities the viewer can see.

- Today: open deals, weighted pipeline, won this month, overdue and due-today tasks, the task queues, deals needing attention (including their last activity) and the manager Team pipeline table count only work the viewer can see.
- The sidebar overdue-task badge counts only visible tasks.
- Search lists and counts deals, loans and tasks the viewer can see, and never redirects to or suggests one that is hidden. Companies, people, member numbers, referral sources and networking events are shared. A loan number in a hidden unit finds nothing and never jumps to the loan.

## Relationship manager from Tableau

Company lists, search and the company CSV call the owner the relationship manager. When a Tableau feed sets it, `company.setOwner` answers 409 "Set in Tableau. Change it there; the CRM follows on the next sync." unless an admin switched that company to "manage RM in the CRM". See `docs/tableau.md`.

## Merging duplicates

A merge is always a person's choice, never a rule on a shared name or email. Admins and managers use `Merge into…` on a company or contact page, or on `/companies/duplicates`: pick the record to keep, then read the preview. The preview lists every field where the two differ with a choice of the kept record's value (the default) or the other's, preselecting the other's only when the kept record has nothing; it also counts what will move.

- `company.merge` and `contact.merge` (admins and managers, taking the kept record's version) move the other record's links in one transaction, then archive it with `merged_into_id`. Moved: people and roles, deals, loans, guarantees, memberships, activity links, tasks, referral sources, prospect entries, sequence enrollments, vendor records, Tableau rows, links and figures, enrichment facts and lookups, possible matches, custom field values, linked folders and `source_records`. A contact also moves deal roles, deals as primary contact, vendor orders and Apollo details the kept contact lacks; emails and phones are unioned, a value the kept contact has stays on the other, and a moved primary becomes secondary when the kept contact already has one.
- A row that would duplicate one the kept record already has (the same role, member number, fact or custom field) stays with the archived record. Moves are table driven (`src/commands/merge-moves.ts`); `test/merge-coverage.test.ts` fails when a table that references a company or contact is not listed.
- The audit holds both records. `merges` lists the rows that moved, the kept record's replaced values and its link counts after the merge. The other record's address redirects to the kept record with "was merged into".
- Teams: a manager is refused (403) when either record carries deals, loans, tasks or other work in a team the manager cannot see; an admin merges. Moved rows keep their own team stamp, so every wall still holds afterwards.
- `company.undoMerge` and `contact.undoMerge` (admins, and managers who see every team) restore the archived record, the replaced values and exactly the recorded rows, within 7 days and only while nothing was added to or changed on the kept record. The notice after a merge carries Undo.
- `/companies/duplicates` lists each group with owner, city, deals, people or companies, loans, membership, created date and source (import file or typed). Deal and loan counts are only those the viewer can see. It is linked from the Companies and Contacts lists for admins, and for managers when they could merge a pair.

## Sorting and bulk Set owner

`/companies`, `/contacts`, `/deals`, `/loans` and `/tasks` sort by header links (`?sort=<key>&dir=asc|desc`, filters kept; `src/http/pages/sorting.ts`). Each list has a whitelist of keys read from the loaded rows, never put in SQL; an unknown key shows the default sort. Defaults: deals by expected close, companies and contacts by name, loans by maturity, tasks by due date (Done by completion, latest first). The current column shows an arrow and `aria-sort`. No list column is under 8rem and words are not broken mid-way.

Managers and admins can tick rows on `/deals`, `/companies` and `/contacts`, choose a person and press **Set owner** (`POST /owners/bulk/:kind`). The person must be on a team the manager manages. Each record runs its own owner command (`deal.setOwner`, `company.setOwner`, `contact.setOwner`) in one transaction, so each has its audit entry. A record the manager cannot see, or a deal outside their line, or one that already has that owner, or a company whose manager Tableau sets, stays as it was and the notice says why. The notice reads "Moved 5 deals to Tom Reyes" with **Undo**, which sets each record back to the owner the audit log shows it had before (`POST /owners/bulk/:kind/undo`), only for records still owned by that person.

## Saved views

`/deals`, `/companies`, `/contacts`, `/loans` and `/tasks` show tabs above the table: Standard (the list as it opens), the views shipped for that list, then the person's own views and those shared with their team. Shipped views are code, not rows (`DEFAULT_VIEWS` in `src/domain/saved-views.ts`): deals have My open deals, Closing this quarter (the `close=quarter` filter on expected close) and Stuck (30 or more days in stage); companies have My members and My prospects.

- **Save this view** (beside the tabs) stores the address's filters and sort under a name in `saved_views` (migration `0052_saved_views.sql`), per person; the form is folded and the page ends with a notice "Name: Saved. The view is a tab above the list." While the address matches one of the person's own views the folded form is **Rename or delete this view** instead. Names are unique per person and list, ignoring case (409).
- A view is stored only when every name in its query is one of the list's filters or `sort` and `dir`, with a sort key the list has and a value of at most 100 characters (`VIEW_WHITELISTS`; a custom-field filter `cf_<id>` is allowed). Page numbers, notices and `remember` never are. Anything else is refused with 400. A stored query is checked again when a tab is drawn and anything the list no longer accepts is left out. `test/saved-views.test.ts` fails when a whitelist's sort keys differ from the page's.
- Commands (every signed-in role, an own-row rule): `savedView.create`, `savedView.rename`, `savedView.share`, `savedView.delete` (archives the row). Rename, share and delete take the row's version and belong to the owner or an admin; another person's view answers 404.
- Sharing is for admins and for managers on a team they manage: the form's "Share with team" choice puts the view on that team's members' tabs and on every team below it. A view only carries filters, so each viewer's own sight still decides which rows the list shows.
