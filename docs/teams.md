# Teams and visibility

A tree of **units** (root, then teams under it) decides whose work a person sees. Every user has one **home unit**; roles still come from Entra. Every row of *work* carries a `unit_id`. The shared directory (companies, contacts, memberships, referral sources, vendors, pipelines, choice lists, custom fields, templates, branches) carries none and is one directory for everyone.

New databases start with one unit, "All teams" (`ROOT_UNIT_ID`, `00000000-0000-4000-8000-000000000001`), holding every user and every row, with no walls. A new sign-in lands there. While nobody is walled off, everyone sees everything, `visibleSql` is `1 = 1` and query plans are unchanged. An admin builds the tree at Settings, Teams and places people in it.

## The rule

A user with home unit V and a role sees a work row stamped R when the first matching line says so.

1. Admins, and system or import actors: yes.
2. A `block` link applies to (V, R): no.
3. The user is a manager and V is R or an ancestor of R: yes (managers see down their own line, through walls).
4. V and R are in the same compartment: yes. A compartment is the nearest unit at or above a unit that is **segregated**, or the root.
5. A `share` link applies to (V, R): yes.
6. Otherwise no.

A link between units A and B applies to their subtrees, but never reaches through another wall: it applies to (V, R) when A covers V, B covers R, V is in A's compartment and R in B's (or the same with A and B swapped). Segregation is two-way: a walled team stops seeing the commons and the commons stops seeing it. Analysts follow the same rule as bankers; the role still decides what they may change. Units are never deleted; archived units still take part in the tree, so their records stay visible by the same rule.

Sight is an extra AND on top of existing per-user rules (a banker's own prospect lists and enrollments, saved reports, and mailbox privacy: only the mailbox owner and admins open a stored message or see a connection). One exception widens it: a logged email is visible to a user whose own mailbox holds it, whatever unit it sits in.

## Tables

`units` (tree; `segregated`; `archived_at`; versioned), `unit_links` (`share` or `block` between two units, `unit_a_id < unit_b_id`, one per pair), `users.unit_id`.

**Stamped** tables carry `unit_id`: `deals`, `loans`, `activities`, `tasks`, `prospect_lists`, `sequences`, `sequence_enrollments`, `record_folders`. **Derived** tables take their parent's unit through a column: `deal_contacts`, `deal_events`, `deal_vendors` (deal); `loan_guarantors` (loan); `activity_links`, `calendar_events` (activity); `prospect_entries` (list); `sequence_steps` (sequence); `sequence_sends` (enrollment); `folder_shares`, `folder_copies` (record folder); `custom_values` (deal or loan, by `object`), `loan_ticklers` (loan), `deal_requests` (deal), `activity_notices` (activity). `favorites` are per user and carry no unit; every read joins the starred record through the viewer's sight. A derived row with no parent (a calendar event with no activity) is visible only to viewers who see every unit.

Stamping is done by triggers, so no handler can forget it. The first match wins:

| Table | Unit |
| --- | --- |
| `deals` | owner's home unit, else creator's, else root |
| `loans` | originating deal's, else officer's, else creator's, else root |
| `tasks` | linked deal's, else linked loan's, else owner's, else creator's, else root |
| `activities` | creator's (a sequence stop note: the enrollment's; a logged email or calendar meeting: the mailbox owner's); then the first deal or loan link moves a note, call or meeting to that deal's or loan's unit. An email never moves |
| `prospect_lists` | owner's |
| `sequences` | owner's, else creator's |
| `sequence_enrollments` | linked deal's, else the enrolling user's |
| `record_folders` | the deal's when the folder is a deal's, else the linking user's |
| `users` | root |

Writing a note, call or meeting on another team's deal hands that note to that team: it is stamped with the deal's unit. A logged email keeps the unit of the mailbox that holds it, even when mail matching links it to a deal in a team the mailbox owner sees through a share link, and `activity.link` refuses (404) a viewer who sees the email only through their own mailbox. When a deal's `unit_id` changes, its tasks, enrollments and deal folder follow in the same statement, and so do the activities whose first deal or loan link is that deal, never an email (loans move their tasks and the activities first linked to them). Notes first linked to another team's deal stay where they are. Clearing a `unit_id` is refused. These moves are derived data: no version bump and no audit row of their own.

## The helper API

Two modules; every later slice uses only these.

### `src/auth/sight.ts`: who sees what

```ts
type Sight = {
  userId: string;
  homeUnitId: string;
  all: boolean;                       // every unit is visible
  unitIds: readonly string[];         // visible units (empty for system sight)
  manages: readonly string[] | 'all'; // where manager-only actions on work are allowed
};
sightOf(db, actor): Sight       // actor.sight, attached once per request, else loaded now
loadSight(db, actor): Sight     // three small queries; system and import actors get SYSTEM_SIGHT
unitVisible(sight, unitId)      // the way to ask about one unit (reads `all` first)
computeSight(units, links, user) // the pure rule, tested as a table
```

`src/auth/sessions.ts` attaches `actor.sight` when it builds the session actor, so it is computed once per request and a move or a new wall applies on the next request. Test actors carry none and are loaded on each use.

### `src/auth/scope.ts`: where it applies

```ts
visibleSql(sight, table, alias): string
requireVisible<T>(db, sight, table, id, label): T   // the row, or AppError(404, `${label} not found`)
canSee(db, sight, table, id): boolean
requireManages(sight, unitId): void                  // 403 outside a manager's own line
SIGHT_CHECKED                                        // marker for SQL keyed by an already-checked parent id
unitOfUser(db, userId): string
```

**Pages read through `visibleSql`.** It returns a parameter-free fragment starting with a `/*sight:<table>*/` comment, so it can go in a WHERE, a JOIN condition, a SELECT-list subquery or a builder `from` string without disturbing `?` order. `alias` is the name the query gives the table; pass the table name when it has none. It refuses a table that is not scoped, an alias that is not a plain name and a unit id that is not a UUID.

```ts
const sight = sightOf(db, actor);

// A list: add the fragment to the WHERE clause.
db.prepare(
  `SELECT d.id, d.name FROM deals d
   WHERE d.status = 'open' AND ${visibleSql(sight, 'deals', 'd')}
   ORDER BY d.name`,
).all();

// A join: hidden parents drop out of the joined columns instead of leaking their names.
db.prepare(
  `SELECT t.id, t.title, d.name AS deal_name
   FROM tasks t
   LEFT JOIN deals d ON d.id = t.deal_id AND ${visibleSql(sight, 'deals', 'd')}
   WHERE ${visibleSql(sight, 'tasks', 't')}`,
).all();

// A count or total is a read too: counts of hidden work must not appear.
db.prepare(`SELECT count(*) AS n FROM loans l WHERE ${visibleSql(sight, 'loans', 'l')}`).get();

// A derived table takes the same call; the fragment checks the parent for you.
db.prepare(`SELECT e.* FROM deal_events e WHERE ${visibleSql(sight, 'deal_events', 'e')}`).all();
```

**A record page calls `requireVisible` first**, and so answers 404 for a hidden record exactly as for a missing one (never 403, which would reveal it exists):

```ts
const deal = requireVisible<DealRow>(db, sightOf(db, actor), 'deals', params.id, 'Deal');
```

Then read what hangs from that deal by its id. That SQL is already protected by the check above, so mark it so the SQL auditor knows it was deliberate:

```ts
db.prepare(`SELECT ${SIGHT_CHECKED} * FROM deal_events WHERE deal_id = ?`).all(deal.id);
```

`requireVisible` and `canSee` look rows up by `id`; for `deal_contacts` and `custom_values`, which have none, check the parent. `requireManages(sight, row.unit_id)` guards manager-only actions on work (reassigning an owner); outside their line a manager acts as a banker. Admins and system actors always pass.

Shared pages (company, contact, referral source, vendor) render their own fields for everyone and filter the work rows they list with `visibleSql`.

### Commands: nothing to add

The gateway (`runNested` in `src/commands/gateway.ts`) enforces sight for every command, so write handlers need no unit code:

1. It loads the sight from the **database** (never from the actor), passes it to the handler as `context.sight`, and sets it as the ambient sight for the duration of the command (restored afterwards, also on failure).
2. `findRow`, and so `requireRow`, `versionOf` and `reload` in `src/commands/shared.ts`, return `undefined` for a scoped row the actor cannot see. A hidden record is "not found": `checkVersion` answers 404 before any handler runs, and an existing `requireRow(db, 'deals', id, 'Deal')` is a 404 for another team with no change at the call site. Code running outside a command (the demo seed, runners calling helpers directly) has no ambient sight and sees every row.
3. After the handler, the backstop `assertOutcomeVisible` checks the outcome and each `related` entry: a scoped record the actor could not see before the command (or cannot see afterwards) raises 404 and the transaction rolls back. A command that deliberately hands work to a team the actor cannot see (a deal owner change, `user.setUnit`) declares `handsOff: true` on its definition; its `before` rows must still be visible.

```ts
// A handler: nothing about teams appears in it.
handler: ({ db, input, now }) => {
  const before = requireRow<DealRow>(db, 'deals', input.id, 'Deal'); // 404 for another team
  updateRow(db, 'deals', before.id, now, { name: input.name });
  return reload(db, 'deals', 'deal', before.id, before);
},
```

A raw `SELECT ... FROM deals WHERE id = ?` inside a command bypasses step 2; replace it with `requireRow`. Step 3 still rolls back an outcome that names a hidden row.

`RECORD_TYPES` (in `scope.ts`) maps every record type a command audits to its scoped table, or `null` for the shared directory and settings. A command that audits a new type adds a line; `test/scope.test.ts` scans the command modules and fails when one is missing.

## System code

Mail sync, calendar sync, the sequence runner, vendor review runner, concept intake and imports run as `system:` or `import:` actors and get `SYSTEM_SIGHT`: they see and write every unit. Stamping still places what they create: the owner's unit, else the creator's, else the root.

Shared helpers that both pages and system code call take the sight explicitly: `loadComposeContext`, `onlyOpenDeal`, `listEntries` and `mergeTemplate`. Pages pass `sightOf(db, actor)`; the runner passes `SYSTEM_SIGHT`.

The gateway's after-handler backstop accepts a row the command itself deleted (for example the email activity removed with its last link): the handler read it through `requireRow` under the actor's sight first.

## Tests and the harness

- `test/sight.test.ts`: the rule as a table (open tree, wall, nested wall, manager line, share, block, block beats share, a link not reaching through a wall, archived units).
- `test/scope.test.ts`: `visibleSql` output and refusals, derived tables, the own-mailbox exception, `requireVisible`, `requireManages`, the record-type scan, the demo seed leaves no row without a unit.
- `test/gateway-sight.test.ts`: a North banker's `deal.update` on an East deal is 404 with no audit row, no receipt and no change; the backstop; `handsOff`.
- `test/schema.test.ts`: the root unit and the stamping and move triggers.
- `test/sight-harness.ts`: `buildTeams()` (open teams North and South, walled team East, each with an owner and one deal on the same company, built with direct SQL), `addUnit`, `addLink`, `addMember`, `crawl(db, actor, paths)` (GET pages over HTTP as a signed-in actor) and `unguardedSql(db, action)` (every statement that touches a scoped table without a `/*sight:` marker). A module test crawls a viewer's pages, changes work in another team, crawls again, and asserts the bytes are equal.

## Teams admin

Admins manage the tree at `/admin/teams` (Settings, Teams). Managers and below get the no-access page. The page lists every team in tree order with its active people, a **Walled** or **Archived** tag, and per team: rename, move under another team, a wall checkbox, add a team beneath it and archive (restore for an archived one). The top team can only be renamed and given sub-teams. Below the tree, links between two teams are listed with a remove button, and one form makes a share or block (saving a pair that already has a link changes its effect).

`/admin/users` has a Team column for managers and, for admins, an Edit page (`/admin/users/:id`) with a "Set team" form with a tick box "Move the deals and loans they own".

Commands, all admin only and audited (record types `unit`, `unit_link`, `user`):

| Command | Rule |
| --- | --- |
| `unit.create { name, parentId }` | Parent exists and is not archived. At most 6 levels, counting the top team as level 1. Sibling names are unique ignoring case (409). |
| `unit.rename { id, name }` | Versioned. |
| `unit.move { id, parentId }` | Not the top team. Not under itself or one of its own sub-teams. The moved subtree must fit in 6 levels. Refused (409) when it would make two teams joined by a share or block link into an ancestor and a descendant. Records keep their `unit_id`; sight follows the new position on the next request. |
| `unit.setSegregated { id, segregated }` | Not the top team (400): it is the commons. |
| `unit.archive` / `unit.restore` | Archive is refused (409) while the team holds an active user or an unarchived sub-team, and for the top team. Restore needs an unarchived parent. Archived teams stay in the tree and their records stay visible by the same rule. |
| `unitLink.set { unitAId, unitBId, effect }` | `share` or `block`. The two teams must differ and neither may be an ancestor of the other (400). One link per pair, stored with the lower id first. |
| `unitLink.remove { id }` | Versioned; the row is deleted. |
| `user.setUnit { id, unitId, moveBook }` | Target exists and is not archived; 409 when already there. The person's prospect lists, personal sequences, enrollments without a deal and open tasks with no deal or loan always move with them. Only with `moveBook` do the deals they own and loans they are officer of move too (each with its own audit row; a deal's tasks, activities, enrollments and folder follow by trigger). Declared `handsOff`. |

## Handing work out of sight

`deal.setOwner` moves the deal to the new owner's team, and the deal's open tasks held by the old owner go with the new owner (finished tasks stay). When the new owner's team is one the actor cannot see, the command refuses (409, code `leaves_sight`) unless `confirmLeavesSight` is true. The deal form then shows a second page, "You will no longer see this deal after the change. Only an admin or a manager above that team can move it back.", with Confirm and Cancel; after confirming it returns to the deals list with a notice, never to the hidden deal. A loan stays in the team of its deal whoever is officer, so officer changes never leave sight.

A user handover also offers **Relationship team places** (`company_team` rows of the leaving banker); a place the receiver already holds on that company stays with the leaver. A relationship team place is directory data and grants no sight: a member sees the company's deals, loans and activities only as their own team allows, and the team card and strip leave out members in a team the viewer cannot see.

Owner and officer pickers (deal owner, loan officer, referral source owner, directory owner, report owner and banker filters) list only people whose home team the viewer sees, plus the viewer; admins see everyone. The Banker activity report lists only those people too. The Settings menu shows a link only when its page opens for the viewer's role, and managers read their own line of teams at `/teams`.

## Where each module applies it

Each module page has a Teams section with the details; this is the map.

| Module | What the viewer's sight limits |
| --- | --- |
| [deals](deals.md) | Deal list, CSV, totals, boards, deal page and history, company and contact deal panels. |
| [loans](loans.md) | Loan list, CSV, tiles, panels, guarantors, key dates (anniversaries stay shared), total exposure on company pages and prep. |
| [activities](activities.md), [mail](mail.md) | Timelines, `/activities`, last contact and "not contacted" filters, link chips, upcoming meetings. |
| [tasks](tasks.md) | Task lists, CSV, record panels, Today queues, reassignment. |
| [cards](cards.md) | Events are shared; the "met at" activity is work, so the event page and its counts list only meetings in the viewer's sight. |
| [directory](directory.md) | Today tiles and sections, navigation counts, search, last-contact columns. Companies, contacts and members are shared. |
| [reports](reports.md) | Every report, its CSV, the builder and saved reports, plus a `team` control. |
| [files](files.md), [email](email.md) | Record folders (one per team on a shared company or contact), library links, compose context. |
| [sequences](sequences.md) | Sequences, enrollments, previews, Today counts. |
| [prospecting](prospecting.md) | Lists, entries, CSV, panels. |
| [vendors](vendors.md), [referral sources](referral-sources.md) | Engagements, orders, scorecards and referral metrics count only visible deals. |
| [import](import.md), [concept intake](concept-intake.md) | System actors see every team; created work is stamped by the owner's team, else the root. |

## Existence that can still be inferred

Sight hides work; a few shared rules can still tell a person that something exists elsewhere. Each is accepted and says nothing about who or what:

- **Loan numbers are unique across teams.** Entering a number another team uses is refused as a duplicate (409).
- **A contact is in a sequence once.** The "Already in this sequence" skip count includes enrollments in teams the viewer cannot see.
- **Steps stay locked while anyone is enrolled.** Editing the steps of a sequence answers 409 when people in an unseen team are enrolled; the page names no count or person.
- **Concept intake deals are unowned.** They sit in the open root until assigned, so they are visible to everyone who sees the root and move into the new owner's team on assignment.
- **Shared fields on shared records.** A company's or contact's notes and custom fields, memberships, owner and referral source are visible to every team. Only timeline notes are private to a team.
- **A folder per team.** A company or contact can have one linked folder per team, so a viewer's Files panel shows only their own team's.
- **Archiving a stage or pipeline.** Archiving answers 409 while any team has open deals in it, so a manager can learn that some team does.
- **Saved reports are per person, not per team.** Changing or archiving another person's private report answers 403 by the owner rule; running a shared report applies the runner's own sight.
- **Audit log.** Admins read all of it. Analysts get no entry made by a person in a team they cannot see, and those people are not listed in the User filter.
- **Handover.** A manager moves deals, loans, prospect lists, sequences and enrollments only from teams in their own line; a loan follows its deal's team, else the new officer's. Companies whose manager is set in Tableau stay with that manager and are counted as kept.
- **Another team works this company.** Prospect rows, the Converted confirmation and the new deal page say so when a team the viewer cannot see has open work on the company. They name the team and the people holding the work (or the team's manager) as the next step, never amounts, deal names or stages. This is wanted: walls protect clients from unrelated entities, not from knowing whom to ask, and the note lets bankers check before pitching and avoid friction.
- **Changes panel.** A record's Changes panel shows only the record being viewed.
- **Total exposure.** A company page and its prep sheet say "Some related exposure is not visible to you." when a loan or lending deal that would count toward the company's total exposure sits in a team the viewer cannot see. No amount, name, count or team is given.
- **Renewals.** A maturing loan whose renewal deal sits in a team the viewer cannot see reads "Renewal in progress", and is left off Today's "Maturing with no renewal started". No stage, link, name or amount is shown.

## Guards

All three run on `test/sight-world.ts`: open teams North and South, walled team East, and one record of every kind of work per team, built through the real commands.

- `test/sight-all-routes.test.ts` requests every entry of `routes`, GET and POST, with no exemptions, as a North banker, manager and analyst and a South banker. A request with East's ids must answer exactly like one with random ids, no East name may appear, and no scoped row may change. North's pages must be byte-identical before and after East works, while a South change must show. The SQL auditor runs over the whole crawl: every statement on a scoped table carries a `/*sight:` marker.
- `test/sight-commands.test.ts` aims every scoped command (listed in `test/sight-command-cases.ts`) at East's records as each role that may run it: 404, no audit row, nothing changed. Every other command is in `UNSCOPED_COMMANDS` with a reason, so a new command fails until it is classified.
- `test/sight-static.test.ts`: a `src/` file that names a scoped table in SQL imports `scope.ts` or is allowlisted with a reason; a stale allowlist entry fails too.
- The per-module `test/sight-*.test.ts` files and `test/sight-harness.ts`: the same byte-identity and auditor checks per module.
- Byte-identity blanks only per-request values: the CSRF token, form idempotency keys, suggestion counters and, through `steadyLogClock`, the current minute prefilled in "When" on new call, meeting and note forms. Edit forms keep their stored time.
- `test/backend-speed.test.ts` loads the deals list, a company timeline, Today and the pipeline report over 3 teams of 2,000 deals each within 1,500 ms a page.
- `test/sight.test.ts` (the rule as a table) and `test/gateway-sight.test.ts` (writes by another team answer 404 with no audit row).

## Demo teams

`npm run demo` builds a tree through the real commands (`src/demo/seed-teams.ts`):

- All teams (Dana Whitlock, admin)
  - Business Banking (Marcus Oyelaran, manager)
    - Commercial Team (Priya Nair) and SBA Team (Tom Reyes): open to each other.
    - Portfolio Review (Lena Hofstad, analyst): a **share** link joins it to Special Assets.
  - Special Assets (**walled**; Renee Calder, banker, and Omar Haddad, manager): four deals, a workout loan, notes, tasks and a prospect list on companies Business Banking also works.

Priya and Tom see each other's work. Neither sees Special Assets' deals on a shared company page, in search or in reports, and Marcus does not either: the team is not below him. Renee and Omar see only their own team's work and Portfolio Review's. Lena sees both sides through the share link. Dana sees everything and can lift the wall or change the link at Settings, Teams. See [demo](demo.md).

## Tableau facts

Provider facts from enrichment (`company_profile_facts`, the Business profile panel) are directory data and follow the company's own visibility, like the company. See `docs/enrichment.md`.

`client_facts` and the company relationship manager from Tableau belong to the shared directory, like the company, with one exception: facts from a loan-keyed feed (`key_kind = 'loan_number'`) follow the loan's wall. The Book of business panel on the company page and the line on the contact page leave out a loan-keyed row when its loan exists in a team the viewer cannot see, and so does its Open in Tableau link; admins and viewers who see the loan's team see it. Only the loan number match reads a loan during the sync, and it runs as the system actor. The Book of business report and the Tableau fields in the report builder apply the same loan wall to their sums, and count only the deals and activities the viewer sees. A handover leaves companies whose manager is set in Tableau with that manager. See `docs/tableau.md`.
