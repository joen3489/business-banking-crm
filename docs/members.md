# Members and search

Memberships, the lifecycle they drive, the Members list, global search and the duplicate listing. Table: `memberships` (migration `0003_directory.sql`).

## Commands

- `membership.open` (admin, manager, banker): a company or a person (exactly one), a member number, an opened date and an optional branch. The number is text, trimmed, and keeps leading zeros. The branch defaults to the company's branch (a person has none). Refused with 409 when the record already has an open membership or the number is taken; archived records are refused.
- `membership.close` (writers, versioned): sets the closed date, which cannot be before the opened date; 409 when already closed.
- `membership.reopen` (admin, manager, versioned): clears the closed date; 409 when the membership is open or the record has another open one.
- `membership.correct` (admin, manager, versioned): fixes the member number, opened date and branch; the number stays unique.

Every command ends by recomputing the holder's lifecycle in the same transaction: an open membership means `member`, only closed ones `former_member`, none `prospect`. `recomputeLifecycle` (exported from `src/commands/memberships.ts`) is the only writer of `companies.lifecycle` and `contacts.lifecycle`; a change is recorded as a `related` audit entry for the company or contact.

## Pages

- `/members`, `/members.csv`: memberships with member number, holder (linked), opened date, branch and owner. Open by default. Filters: text (member number, company name, DBA, person name), status (open, closed, all), kind (company, person), branch, opened between two dates.
- `/members/:id`: one membership: summary (number, kind, opened, closed, branch, owner), the contacts linked to a company member or the companies linked to a person member (current roles, named from the Roles at a company list: "CFO", "Outside CPA"), the holder's loans (a person's guaranteed loans) and the holder's timeline. The Members list and the report builder's membership rows link here.
- Company and contact pages start with a Membership panel: the current number and since date, the history, and for writers an open form (no open membership) or a close form. Managers also get reopen and correct.
- `/search?q=`: literal matching (`%`, `_` and `\` are escaped) across pages and reports by name (Go to), companies (legal name, DBA, normalized name), contacts (name, email, phone by digits), member numbers, deals, loan numbers, prospecting lists, referral sources, vendors, tasks (by title) and events (name or place), each hit with a context line (see `docs/foundation.md`). At most 15 per kind, grouped and linked. The one visible result, whichever kind, opens the record; an exact member or loan number does so even when a note mentions it. The results page has no search box of its own; the top bar's box shows the query.
- `/companies/duplicates` (admin, manager): non-archived companies sharing a normalized name and people sharing an email, with owner, city, deal, people, loan and membership counts, created date and source, each with Merge into… (see [directory](directory.md)). The route is registered in `directory-routes.ts`, ahead of `/companies/:id`.

Styles are in `src/http/static/directory.css`.
