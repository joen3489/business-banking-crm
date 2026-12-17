# Referral sources

`referral_sources` (migration `0004`): a kind (`cpa`, `attorney`, `broker`, `existing_member`, `employee`, `partner_lender`, `website`, `event`, `campaign`, `other`), a name, at most one link to a contact, company or user, an owner, notes and an active flag. The seeded "Business Banking Concept website" source (`system_key = concept_website`) cannot be deactivated or change kind.

## Commands

Writers (admin, manager, banker) unless noted. Updates take `expectedVersion`.

- `referralSource.create`: kind, name (default: the linked record's name), optional link, owner (default the actor; null for Unassigned), notes.
- `referralSource.update` (versioned): the same fields; only managers change the owner.
- `referralSource.deactivate`, `referralSource.activate` (versioned): an inactive source cannot be set on a deal.
- `deal.setReferral` (versioned on the deal): an active source and the referral date (default today). If the company has no first referral source, the same transaction sets it to this source and audits the company change.
- `company.setFirstReferral` (managers, versioned on the company): corrects or clears the first referral source.

`deal.setReferral` opens the same task the day the referral is recorded, due that day (the referred date), so the banker can thank the source when the referral arrives; recording it again adds none, and if the open task names another source it is renamed. New relationship uses this command for its Referral source field. `deal.win` calls `openReferralThanks` (in `src/commands/referrals.ts`): when the won deal's source kind is not `website`, `campaign` or `event`, it opens one `referral_thanks` task, "Thank <source> for referring <company>", for the deal owner (the actor when unassigned), due three days after the closed date, with `system_key = referral_thanks:<deal id>` so a reopen and a second win adds none, and neither does a win after the task opened at referral (that task keeps its referral-day due date). The task is audited with the deal.

## Pages

- `/referral-sources`: name, kind, linked record, owner, active, last contacted, and for deals referred in the last 12 months: deals referred, won, won amount (closed amount), loans booked and their original amount (pending loans excluded). Filters for kind, owner (mine, unassigned, a person) and active (active by default); `?sort=won` orders by won amount, `?sort=last` puts the longest without contact first (never contacted at the top) and `?sort=recent` the newest first; "Not contacted in" (30, 60 or 90 days, `?days=`) keeps sources never contacted and sources whose last contact was that many days ago or more; `/referral-sources.csv` downloads the same rows.
- `/referral-sources/:id` opens with an action bar (Log a call, Add task, Email to the first email of its people, Add a person for a source linked to a company), then Summary, whose **Linked to** links the company or contact or reads "Nothing linked yet", and a **People** card (`referral-people.ts`): the person the source stands for, or the current people of its company, with role, phone (`tel:`) and email (`mailto:`), and "Add a person" (`/contacts/new?companyId=`). With nothing linked the card says so and links Edit source. The **Loans booked** figure links to a "Loans booked" card listing the non-pending loans booked from won deals the source sent that the viewer can see, with borrower. The demo links the Okafor and Lindqvist CPAs source to a fictional firm of that name with two people.
- `/referral-sources/new`, `/referral-sources/:id`: summary (with Last contacted) and the same figures all time and for the last 12 months, an Open tasks panel with "Add a task", the Timeline with Log a call, meeting and note, deals referred with status and amount, companies first referred, a Prospecting panel, and edit, deactivate and activate. Rows on the list carry a checkbox for "Add to prospect list".
- The deal page has a Referral source panel with a set or change form; the company page has a Referral panel showing the first referral source, with a correction form for managers.

## Working a source as a relationship

An activity, a task and a prospect list entry can each point at a source (`activity_links.referral_source_id`, `tasks.referral_source_id`, `prospect_entries.referral_source_id`; migration `0053`). The page reuses the shared timeline, task panel and prospect panel. Its timeline also holds the activity linked to the contact or company the source stands for, marked "via". Last contacted is the newest call, meeting or email (notes do not count) linked to the source or that contact or company, as on the Contacts and Companies lists (`lastContactSql('source', ...)` in `src/domain/last-contact.ts`). The thank-you tasks above link to their source and show in its Open tasks. Completing a call, email or follow-up task linked to a source can log it as a note on the source.

A deal counts toward a period by its referral date, else the day it was created. Styles are in `src/http/static/deals.css`.

## Team visibility

Referral sources are a shared directory; the deals behind them are not, and neither are the activity, tasks and prospect lists on them. The timeline, Open tasks, Last contacted (page, list filter, sort and CSV) and Prospecting panel read only what the viewer's team can see, and a list is its banker's own. Deals referred, won, won amount, loans booked and their amount, the "Deals referred" list on a source page, and the CSV count only deals (and their loans) the viewer's team can see. The deal page's Referral panel is absent for a deal the viewer cannot see.
