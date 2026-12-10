# Prospecting lists

A banker keeps named lists of contacts and companies they are trying to reach, with a status, a next follow-up date and a note on each entry. Tables are in migration `0016`.

## Data

- `prospect_lists`: name, description, owner (`owner_user_id`), `archived_at`, version.
- `prospect_entries`: a list, exactly one contact or one company, `status`, `next_follow_up` (ISO date), `follow_up_task_id`, note, `added_by`, version. A contact or company appears once per list.
- Statuses are the `prospect_status` choice list (Settings, Choice lists): New, Researching, Contacted, Responded, Meeting set, Not now, Converted. Not now and Converted cannot be archived. An archived status cannot be set on an entry, but an entry that already holds it keeps it.

## Commands

All are for admins, managers and bankers; analysts read only. A list and its entries can be changed by the list's owner or a manager. Changes are audited and versioned.

- `prospectList.create` (name, description, owner): the owner is the actor; only a manager can name someone else.
- `prospectList.rename` (name, description), `prospectList.archive`. An archived list takes no new entries.
- `prospectEntry.add` (list, contact ids, company ids): adds many at once. Records already on the list are skipped; adding only records already on the list is refused (409). Archived contacts and companies are refused.
- `prospectEntry.setStatus`, `prospectEntry.note`, `prospectEntry.remove`.
- `prospectEntry.setFollowUp` (date or none): makes the entry's one follow-up task for the list owner (type Follow-up, linked to the contact or company, due on the date) through `task.create`. Changing the date updates that task through `task.update`. Clearing the date, or removing the entry, cancels the open task. If the task was finished or cancelled, a new one is made. The task commands run in the same transaction and their audit entries are recorded with the entry's.

## Pages

- `/prospecting` (Sales, Prospecting): lists with owner, entry count and counts by status. A banker sees their own lists; managers, admins and analysts see all. "New list" form for writers.
- `/prospecting/:id`: entries with name, type (contact with roles at company, or company with its type), status select and Save on one line, next follow-up (with an Overdue mark), last contacted, days since, note, and Email, a small "Edit" fold holding the follow-up and note forms, and a small Remove with the confirm step; collapsed rows are about 56px tall and names never break mid-word. A converted company entry shows "Create a deal", which opens the new deal form for that company; no deal is made automatically. Another banker's list is refused (403).
- Filters: status, not contacted in 7, 14, 30, 60 or 90 days, follow-up (overdue, next 7 days), contact role, company type; sort by name, last contacted (longest ago first) or next follow-up. 50 rows a page. `/prospecting/:id/csv` downloads the filtered rows.
- Contacts and Companies lists have a checkbox column and an "Add the checked rows to" list picker with an "Add to prospect list" button. It is a plain form post and needs no script. It shows when the user can write and has a list.
- Contact and company pages have a Prospecting panel with their lists, status and follow-up, and an "Add to a prospect list" form.

## Last contacted

The latest visible call, meeting or email activity linked to the contact (or to the company, for company entries); notes do not count. It is computed in SQL (`src/domain/last-contact.ts`). "Not contacted in N days" matches records never contacted and records whose last contact was N or more days before today in the configured time zone, so a contact exactly N days ago is included. The Contacts and Companies lists offer the same filter with the same SQL.

## Demo

`npm run demo` seeds "Brokers to reach this quarter" (six brokers in different statuses, follow-ups and last-contact dates) and "Borrower prospects" (five companies) for Priya Nair.
