# Prospecting lists

A banker keeps named lists of contacts and companies they are trying to reach, with a status, a next follow-up date and a note on each entry. Tables are in migration `0016`.

## Data

- `prospect_lists`: name, description, owner (`owner_user_id`), `archived_at`, version.
- `prospect_entries`: a list, exactly one contact, company or referral source (`referral_source_id`, migration `0053`), `status`, `next_follow_up` (ISO date), `follow_up_task_id`, note, `added_by`, version. A contact, company or referral source appears once per list.
- Statuses are the `prospect_status` choice list (Settings, Choice lists): New, Researching, Contacted, Responded, Meeting set, Not now, Converted. Not now and Converted cannot be archived. An archived status cannot be set on an entry, but an entry that already holds it keeps it.

## Teams

A list is stamped with its owner's team (`unit_id`) and its entries take the list's team, so a list and its entries are visible only to people who can see that team (see [teams](teams.md)). A list in a hidden team is a 404 everywhere: the index, the list page and CSV, the entry actions, the Prospecting panel on a contact or company, Today, and the "add to list" choices. Last-contacted dates count only calls, meetings and email the viewer can see. Within sight, a banker opens their own lists; an analyst opens every visible list (read only); a manager opens, changes and makes lists for people in their own line, and outside it acts as a banker. Companies and contacts stay one shared directory, so the same contact can sit on lists of several teams without either seeing the other's entries.

## Commands

All are for admins, managers and bankers; analysts read only. A list and its entries can be changed by the list's owner or a manager whose line holds the list's team (admins: any). Changes are audited and versioned.

- `prospectList.create` (name, description, owner): the owner is the actor; only a manager can name someone in their own line (403 otherwise).
- `prospectList.rename` (name, description), `prospectList.archive`, `prospectList.restore`. An archived list takes no new entries and cannot be changed until it is restored; restoring is for the owner and managers, and refuses a list that is not archived (409).
- `prospectEntry.add` (list, contact ids, company ids, referral source ids): adds many at once. Records already on the list are skipped; adding only records already on the list is refused (409). Archived contacts and companies, and inactive referral sources, are refused. The Referral sources list and a source's page offer "Add to prospect list". On a list page a referral source row shows its kind (CPA, Attorney, ...) under "Referral source", opens the source, and counts calls, meetings and email on the source or its linked contact or company as last contacted. Sources have no Email, Add contact or sequence actions.
- `prospectEntry.addContact` (entry, first and last name, email, phone, role): for a company-only entry, runs `contact.create` at that company (same duplicate-email refusal and "Create anyway") and moves the entry onto the new contact in the same transaction. An entry that already has a contact is refused (409).
- `prospectEntry.setStatus`, `prospectEntry.note`, `prospectEntry.remove`.
- `prospectEntry.setFollowUp` (date or none): makes the entry's one follow-up task for the list owner (type Follow-up, linked to the contact, company or referral source, due on the date) through `task.create`. Changing the date updates that task through `task.update`. Clearing the date, or removing the entry, cancels the open task. If the task was finished or cancelled, a new one is made. The task commands run in the same transaction and their audit entries are recorded with the entry's.

## Pages

- `/prospecting` (Sales, Prospecting): lists with owner, entry count and counts by status. A banker sees their own lists; managers see those of their line; admins and analysts see every list in their sight. "New list" form for writers.
- `/prospecting/:id`: entries with name, type (contact with roles at company, or company with its type), status select and Save on one line, next follow-up (with an Overdue mark), last contacted, days since, note, and Email, a small "Edit" fold holding the follow-up and note forms, and a small Remove with the confirm step; collapsed rows are about 56px tall and names never break mid-word. A converted company entry shows "Create a deal", which opens the new deal form for that company; no deal is made automatically. Another banker's list is refused (403).
- `/prospecting?archived=1` lists the archived lists only, each with a Restore button for its owner, managers and admins; an archived list's own page has a Restore card.
- A company-only entry shows "No contact yet" under its name and an "Add contact" fold in its row actions.
- Filters: status, not contacted in 7, 14, 30, 60 or 90 days, follow-up (overdue, due today or earlier, next 7 days; today excludes Not now and Converted), show (contacted in the last 7 days, converted this month by the entry's last change), contact role, company type; sort by name, last contacted (longest ago first) or next follow-up. 50 rows a page. `/prospecting/:id/csv` downloads the filtered rows.
- Contacts and Companies lists have a checkbox column and an "Add the checked rows to" list picker with an "Add to prospect list" button. It is a plain form post and needs no script. It shows when the user can write and has a list.
- Contact and company pages have a Prospecting panel with their lists, status and follow-up, and an "Add to a prospect list" form.

## Already a relationship

Each list row shows a note under the name when the entry's company (or its contact's current company) has work held by someone else. "Already a relationship: Tom Reyes has an open deal and a booked loan." names only bankers whose open deals and pending or booked loans the viewer can see. When open work sits in a team the viewer cannot see, the row names that team, the people holding the work and whom to ask: "Special Assets also works this company (Omar Haddad). Talk to Omar Haddad before pitching new credit." With no named holder it names the team's active manager, and with neither it says "Check with your manager". Amounts, deal names and stages are never shown. The same notes appear as a banner under the title of the company page and of the deal page, and as the first talking point on Meeting prep, so a banker sees them before a meeting and not only when starting a deal or working a list.

Choosing Converted on such a company opens a second page with the same notes and a "Mark converted anyway" button; `/deals/new?companyId=` shows them above the deal form. An email started from a company-only entry opens with the company's first current contact that has an email address in To.

## CSV import

`npm run import -- prospects <list name> <path> --as <owner email> --actor <admin>` fills a list from a CSV of company names and optional contact names and emails. It matches existing records only when exactly one matches and otherwise creates new ones; it is a dry run unless `--commit` is given. Details are in [import](import.md).

## Sequences and Today

Enrolling entries in a sequence goes to people, so company-only entries appear in the preview as "Skipped: no contact" and are never enrolled.

Today shows one line for a banker with active lists of their own: entries to contact today, contacted this week and converted this month, summed over those lists. Each count links to the filtered page of the list with the most matching entries. The same filters produce the count and the linked list.

## Last contacted

The latest visible call, meeting or email activity that has happened (its time at or before now), linked to the contact (or to the company, for company entries); notes do not count. A referral source counts what is linked to it and to the contact or company it stands for. It is computed in SQL (`src/domain/last-contact.ts`). "Not contacted in N days" matches records never contacted and records whose last contact was N or more days before today in the configured time zone, so a contact exactly N days ago is included. The Contacts, Companies and Referral sources lists offer the same filter with the same SQL.

## Demo

`npm run demo` seeds "Brokers to reach this quarter" (six brokers in different statuses, follow-ups and last-contact dates), "Borrower prospects" (five companies), "CPAs and attorneys to see this quarter" (the four accountant and attorney referral sources, two with a logged lunch or call and one with a task), "Chamber of commerce finds" (two company-only entries with no contact yet) and an archived list "Last year trade show leads" for Priya Nair.
