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

- `/referral-sources`: name, kind, linked record, owner, active, and for deals referred in the last 12 months: deals referred, won, won amount (closed amount), loans booked and their original amount (pending loans excluded). Filters for kind, owner (mine, unassigned, a person) and active (active by default); `?sort=won` orders by won amount; `/referral-sources.csv` downloads the same rows.
- `/referral-sources/new`, `/referral-sources/:id`: summary with the same figures all time and for the last 12 months, deals referred with status and amount, companies first referred, and edit, deactivate and activate.
- The deal page has a Referral source panel with a set or change form; the company page has a Referral panel showing the first referral source, with a correction form for managers.

A deal counts toward a period by its referral date, else the day it was created. Styles are in `src/http/static/deals.css`.

## Team visibility

Referral sources are a shared directory; the deals behind them are not. Deals referred, won, won amount, loans booked and their amount, the "Deals referred" list on a source page, and the CSV count only deals (and their loans) the viewer's team can see. The deal page's Referral panel is absent for a deal the viewer cannot see.
