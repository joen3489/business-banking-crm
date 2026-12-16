# Foundation

A runnable server in `src/` with migrations, a command gateway, local-dev auth and a server-rendered page shell. Branches prove the path end to end.

## Run it

```
npm run dev
```

Environment: `CRM_AUTH_MODE` (`local` or `entra`), `CRM_PORT` (default 4410), `CRM_HOST` (default 127.0.0.1), `CRM_DB_PATH` (default `data/crm.db`). The server exits at startup when `CRM_AUTH_MODE` is unset or unknown, when local runs with `NODE_ENV=production`, or when local runs outside `NODE_ENV=test`/`development` without `CRM_ALLOW_LOCAL_AUTH=1`. Local mode signs every request in as a fixed admin and creates that user's row.

Checks: `npm run verify` (Prettier, ESLint, `tsc --noEmit`, tests). Tests alone: `npm test`.

## What exists

- `src/db/`: `connection.ts` opens SQLite (WAL, `synchronous=NORMAL`, foreign keys on, 64 MB page cache, temp tables in memory, a 64 MB journal size limit) and runs `PRAGMA optimize` at open and daily (`scheduleOptimize`, timer unref'd). `0012_indexes.sql` holds the indexes for timelines, the company and contact lists, the task tabs, the activity report and the receipt prune. `migrate.ts` applies `migrations/NNNN_*.sql` in order, each in a transaction, tracked by `PRAGMA user_version`. A migration whose first line is `-- rebuilds-referenced-table` rebuilds a table others reference: foreign keys are off around it and it commits only if `PRAGMA foreign_key_check` finds nothing. `0001_core.sql` creates `audit_log` (append-only by triggers), `receipts`, `branches`, `users` (role `admin`, `manager`, `banker` or `analyst`; Entra object id), `sessions`, `import_batches` and `source_records` (append-only except claiming).
- `src/commands/`: `gateway.ts` runs a command in one `BEGIN IMMEDIATE` transaction: envelope validation (400), receipt replay (same actor, key and hash) or 409 (same actor and key, different hash), zod validation (400), role check (403), `expectedVersion` check (409), the handler, an audit row and the receipt. Any error rolls everything back. The gateway also loads the actor's team visibility (`Sight`) from the database, sets it as the ambient sight for the command, passes it to the handler as `sight`, and after the handler rolls back with 404 any scoped record the actor could not see (a command that hands work to another team sets `handsOff`); `findRow` and so `requireRow` and `versionOf` return nothing for a hidden row. See [teams](teams.md). `SOURCED_TABLES` lists tables whose rows may claim a source record. `index.ts` is the registry. `branches.ts` holds `branch.create` and `branch.rename` (admins).
- `src/auth/`: `actor.ts` (roles, auth mode, Entra config), `sessions.ts` (cookie sessions stored by token hash, CSRF token per session; the session actor carries its `sight`, computed once per request), `sight.ts` and `scope.ts` (team visibility: [teams](teams.md)).
- `src/http/`: `app.ts` (dispatch, sign-in redirect, role gate, CSRF), `router.ts` (route type and access levels), `routes.ts` (the route table), `forms.ts`, `form-errors.ts`, `form-state.ts`, `security.ts` (headers, 64KB body limit, same-origin POSTs), `html.ts` (the escaping `html` template and `layout`), `csrf.ts` (fills the shell), `nav.ts` (sidebar and top bar), `pages/` (widgets and the Today page) `static-assets.ts` (the stylesheet and response compression) and the stylesheet in parts under `static/`.

Routes: `GET /healthz`, `GET /static/styles.<hash>.css`, `GET /static/styles.css`, `POST /api/commands` (JSON), `GET /` (Today).

## Serving

- The stylesheet parts are joined once at boot and hashed. Pages link `/static/styles.<hash>.css`, sent with `Cache-Control: public, max-age=31536000, immutable`; `/static/styles.css` returns the same content with `max-age=300`. HTML stays `no-store`.
- HTML, CSS, CSV and JSON bodies of 1 KB or more are gzipped (`node:zlib`) when `Accept-Encoding` allows it, with `Vary: Accept-Encoding`.
- `createApp` takes a `log` function; `server.ts` passes one that prints a JSON line per request: time, level, request id (also sent as `X-Request-Id`), method, route pattern (`/companies/:id`, or `unmatched`), status, milliseconds, user id and role. Query strings, bodies, emails, names and path ids are never logged. A request over 500 ms or a 5xx is logged with `level: "warn"` (and `slow: true`).
- `/healthz` (`src/ops/health.ts`) runs `SELECT 1`, compares `PRAGMA user_version` with the newest migration file and returns `{ ok, db, migrations: { applied, latest, pending }, lastSyncAt, mailSyncAgeSeconds, version }`. It answers 200 when `ok` is true and 503 when the database fails or a migration is pending. `deploy/health-check.sh` polls it.
- Dark mode: the colour tokens in `static/tokens.css` are `light-dark()` pairs, so the page follows the browser setting by default. The account menu has Light, Dark and System buttons that post to `/me/theme`; the choice is saved on the account (`user_preferences`: `user_id`, `theme`, `version`; command `user.setTheme`) so it follows the person to any browser, and also in the `crm_theme` cookie (one year, cleared by System), which is the fallback for the sign-in page and for accounts that have not saved a choice yet; a cookie set earlier is shown until the first save, which stores the choice on the account. The account value wins when both exist and written to the page as `data-theme` on `<html>`. No script is involved.
- On SIGTERM the server stops the optimize and prune timers, stops mail sync and waits for the run in flight, closes the HTTP server, checkpoints the WAL (`TRUNCATE`) and closes the database; a 10 second timer forces exit.

## Shared list filters

`src/http/pages/filters.ts` holds `likePattern` (a LIKE pattern that matches text literally) and `ownerFilter(column, owner, actorId)` (`mine`, `unassigned` or `none`, a user id, or empty for no filter). Lists and boards use them for their owner and search clauses.

## Pickers

`companyOptions`, `contactOptions`, `userOptions` and `referralSourceOptions` return options that `selectField` draws as a picker (`src/http/pages/picker.ts`). With 200 choices or fewer it is a text box bound to a `<datalist>`; names shared by several records show a short id after the name. With more it is search then choose, with no JavaScript: a text box and a Find button (`formmethod="get"`) that reloads the page with every entered value in the query, then a select of up to 50 matches. Each picker adds a hidden `_picker` field (`name:kind`); `readForm` turns what was posted into an id before a command runs. A value that is already an id stays. A typed name that matches exactly one record, ignoring case, becomes its id; none or several is a 400 asking the user to choose, and the form is drawn again with what was typed. Filters spread the option arrays into plain selects, which are not pickers.

## Pagination

`src/http/pages/paging.ts`: `pageOf(rows, params)` takes 50 rows of an already ordered list (every list orders by its sort keys and then id, so pages never repeat or skip rows), and `pager(slice, params)` draws "Showing 51–100 of 340" with Previous and Next links that keep the query. A page past the end shows the last page. `csvQuery(params)` is the CSV link's query without `page`; exports contain every matching row. Deals, tasks, companies, contacts, loans, members and referral sources paginate.

## Search

`/search?q=` lists each type with its full count and its first 15 hits, and a "Show all N" link (`&type=companies`) that lists up to 200. An empty query points at the top bar's search box (the results page has no second box). When everything the viewer can see adds up to one hit, in any type, the page redirects to that record; an exact member or loan number that is the only hit (notes and calls aside) does so too.

Words match in any order, each as the start of a word in the name ("dental term" finds "Larkspur Dental Group Term loan"); the whole query still matches as a fragment, which keeps emails and part-words working. Types searched: companies (legal and trade names), people (names, emails, phones), member numbers, deals (names), loans (numbers), referral sources, tasks (by title, through `visibleSql`), networking events (name or place), and "Notes and calls" (subject and body of notes, calls, meetings and logged email, with a snippet around the first matching word; each hit links to the first deal, loan, company or person it is linked to that the viewer can see). A query of two or more words also matches a person against the companies they work at now ("marsh machining" finds Gideon Marsh and Marsh Machining). Deals, loans, tasks and activities go through `visibleSql`, so hidden work never matches or counts; a logged email follows the same rule as the timeline. With no results the page offers "Did you mean" when a word of four or more letters is within two edits of a known name word, or shares its stem with one ("brewery" and "Brewing"), and the corrected query finds something. Matching is plain SQL `LIKE` (no FTS). The top bar's search box lists in a `<datalist>` (`searchSuggestions` in `src/http/recents.ts`) the records the viewer last created or changed (companies, people, deals and loans they can see), then up to 40 each of their own companies, contacts and open deals; deals go through `visibleSql`, so a deal in a team the viewer cannot see is never offered.

## Gateway heartbeats

A handler outcome may set `skipAudit`. The gateway honours it, and skips the receipt and the request hash, only for the mail runner's own commands (`system:mail` running `mail.recordSync`, `mail.storeMessages` or `mail.prune`) and for `recordView.log` (any signed-in person opening a record page, `docs/audit.md`); every other command is audited and receipted as before.

## Access levels

A route's `access` is `public`, `staff` (every signed-in role, the default), `writer` (admins, managers, bankers), `manager` (admins and managers) or `admin`. A signed-out request to anything but a public route is sent to `/sign-in` (401 for `/api/*`); the wrong role gets 403.

A POST needs an `Origin` header matching the host (or `Sec-Fetch-Site: same-origin`) and the session's CSRF token (`_csrf` form field, or `X-CSRF-Token` for `/api/*`). Forms get the field from `postForm`, or `csrfField()` in a hand-written form.

## Form errors

A form POST that fails with 400 or 409 answers with the page the form lives on, status 400 or 409, instead of a bare error page. Success still redirects (303); 401, 403, 404 and `/api/*` JSON are unchanged.

- `postForm` writes two hidden fields: `_form` (its action, which identifies the form) and `_page` (the GET path and query it was rendered on, taken from a request-scoped store in `form-state.ts`).
- `runRoute` in `app.ts` catches the AppError, and `rerenderForm` (`form-errors.ts`) re-runs the GET handler for `_page` with a request-scoped `FormState` `{ formId, values, message }`. `_page` must be a local path that matches a GET route; otherwise, or if the re-render fails, the original error page is sent.
- Chosen over fill-in markers: field helpers (`textField`, `selectField`, `checkboxField`, `textAreaField`, `moneyField`, `dateField`) return a `FieldHtml`, a `SafeHtml` that can draw itself again with posted values. `postForm` redraws only its own fields, and only when its `_form` matches, so there is no HTML parsing and values pass through the same `html` escaping. Pages need no change as long as their fields come from the helpers and the form from `postForm`.
- `layout` puts `<p class="error" role="alert">Couldn't save: ...</p>` at the top of `<main>`. The gateway turns zod issues into short plain-English sentences (`src/commands/messages.ts`, for example "Purchase price must be a dollar amount like 1,500.00."; the first three are shown, then "(and N more)"). The API `{ error }` labels fields from their names (`purchasePriceCents` is "Purchase price"); the AppError also carries `issues` (`{ path, text }`), and the banner swaps in the form's own label for each path when it knows one (for example "Interest rate (%)"), falling back to the message.
- Beside the field: each field helper also draws the problem the failed form reported for it (`fieldErrorFor` in `field-errors.ts`): a `<span class="field-error" id="<name>-error">` after the input, with `aria-invalid` and `aria-describedby` on the input. Issue paths map to form names the same way as the banner labels (`...Cents` to `...Dollars`, `...BasisPoints` to `...Percent`). A required text field says "(required)" in its label. A duplicate create carries `AppError.existing` (`{ type, id }`), so the banner and the Legal name (company) or Email (contact) field link to "Open the existing company" or "contact". Fields that belong inside a fold go in a `FieldGroup` (for example `loanTermsFold`), which redraws its children and opens when the form failed; `postForm(..., { grid: true })` forces the two-column layout.
- `_csrf` is never read from the submitted values; the session token fills the placeholder as always. A `type="password"` text field is never redrawn with a posted value.
- Stale version (409 with `AppError.code === 'stale_version'`, set by the gateway): the submitted values stay in the form, the hidden `expectedVersion` is the current version, and the banner says "This record changed since you opened it. Your edits are kept below. Saving again will replace the newer version." with a "Discard my edits" link to the plain page. For other 400 and 409 failures the submitted values and the submitted `expectedVersion` are kept; a non-integer `expectedVersion` falls back to the current version.
- Only a 200 `text/html` re-render is used, and only its body and type: its headers (such as the sign-in page's CSP) are dropped. If the target throws (a 403 for the role, a 404) or is not an HTML page, the original error page is sent; non-AppError failures are logged.
- Pass fields directly in the `postForm` array. Wrapping them in another `html` template turns them into plain markup and loses pre-fill.

## Add a command

1. Add a migration if the command needs a table or column: `src/db/migrations/NNNN_name.sql`.
2. In a file under `src/commands/`, call `defineCommand({ schema, roles, handler })`. Add `currentVersion` when the command changes an existing row, so the gateway enforces `expectedVersion`. The handler returns `{ recordType, recordId, before, after, result }`, and may add `related: [{ recordType, recordId, before, after }]` for other records it changed; the gateway writes one audit row for each in the same transaction.
3. Register it in `src/commands/index.ts`.
4. Add a test in `test/` that covers the success path and the role refusal.
5. Reuse `src/commands/shared.ts` (`insertRow`, `updateRow`, `requireRow`, `reload`, `versionOf`, and the role lists `ALL_STAFF`, `WRITERS`, `MANAGERS`, `ADMIN_ONLY`) for new commands.
6. For pages, export a `Route[]` from the module's `src/http/<module>-routes.ts` and spread it into `routes` in `src/http/routes.ts`. Handlers call `runCommand` (usually through `runForm`). Build HTML only with the `html` template.

## App shell

A page a person may not open answers 403 "No access" with a Back to Today button first and Sign out second. `layout` opens every page at `SESSION_CONTROLS_MARKER`, which `fillPage` replaces with the sidebar and top bar, and closes after `<main>`. The sidebar groups: Today, Tasks, Meetings, Key dates; Sales (My pipeline, Deals, Prospecting); Relationships (Companies, Contacts, Loans); Insights (Reports, Forecast, Goals; folded for bankers, open for analysts, managers and admins, and first in the phone menu for managers and admins); More, folded (Pipeline boards, Referral sources, Members, Activities, Vendors, Networking events, Team library); and, for admins and managers, Settings, folded. A banker's first screen is ten links, each with its own icon (Settings links share one). The admin's Settings links for events and the library are "Event settings" and "Library settings", so no label repeats. Tasks carries a badge with the user's overdue open tasks. Exactly one sidebar link is current (`aria-current="page"`): of the links whose path covers the page, the most specific, so on `/reports/summary` Executive summary is current and Reports is not; the phone tab bar picks its current tab the same way. The top bar has a search box on every page (GET `/search`, keyboard reachable, no script; the results page shows the query in it), a New menu (not for analysts) and an account menu with the Outlook connection, My email templates, My sequences, Settings for managers, and Sign out. Helpers: `pageHeader`, `statTiles`, `card`, `pill`, `table` in `pages/layout-widgets.ts`; `breadcrumb`, `recordColumns`, `summaryList`, `panel`, `addDetails` in `pages/record-layout.ts`; form fields and `postForm` in `pages/widgets.ts`.

## Design rules

Stylesheets in `src/http/static/` are served as one file in the order listed in `STYLESHEET_PARTS` (`src/http/static-assets.ts`); each part stays under 400 lines. Board styles live only in `deals.css`. No inline styles, no client script.

- **Tokens** (`tokens.css`): type `--fs-xs/sm/md/lg/xl` (12/13/14/16/24px); spacing `--space-1..6` (4/8/12/16/24/32px); `--control-h` 36px, `--control-h-small` 32px, `--control-h-touch` 44px; `--radius-sm`, `--radius`, `--radius-card`, `--radius-pill`; colors in ink/background/line sets, `--on-accent`, and `--bar-fill`, `--bar-committed`, `--bar-track`. Other files use tokens, not hex values or magic numbers. `--faint` (#5b667f light) and `--input-line` (#7f8aa0 light) are set so text and controls meet contrast minimums. Colours are `light-dark()` pairs.
- **Buttons**: a bare `button` or `.button` is secondary. `.primary` is the filled accent button, at most one per card or page (New, Save, Create, Log, Add, Open). `.tertiary` is a text button. `.danger` is red text on a red border, filled on hover (Archive, Remove, End role, Close, Deactivate, Disconnect). `.small` is 32px, for tables, boards and card headers. Controls grow to 44px only under `@media (pointer: coarse)`. Buttons carry no margin; group them in `.actions` (flex with a gap).
- **`postForm(action, label, fields, version?, options?)`** chooses the variant from the label; `options` is `{ variant, small, confirm }`. Danger buttons are small, and Archive, Remove, End role and Disconnect sit in a `<details class="confirm">` that asks "Are you sure?" before showing the real button ("Yes, archive").
- **Tables** come from `table()`: `thead`, `th scope="col"`, `tbody`, and `numericColumns` for right-aligned tabular figures. A table inside a card has no border of its own. Rows highlight on hover.
- **Filter bars** are `form.filters`, a grid of `minmax(170px, 1fr)` columns. End them with `filterActions()`: a secondary Filter button and, once a filter is in the query, a Clear link. CSV export is `csvButton(href)`, a small secondary button in the page header actions.
- **Boards** use the full page width with 240px columns. A card's stage select and small Move button share one row. Column totals are two lines: count and amount, then the weighted amount, muted.
- **Stat tiles** show whole dollars, mute a zero figure, and show a `bad` tile in the danger color while it is above zero.
- **Pills** are tone-coloured: open `info`, won and active `good`, lost and closed `bad`, prospect `warn`.
- `layout()` puts a skip link to `#main` first on every page.

## Look and theme

- **Palette**: an original navy and blue palette on a warm off-white page (`--ground` #f6f4ee) with white cards (`--surface`); brand blue `--accent` #1f5aa8 (dark #7fb2f5). Every colour is a `light-dark()` pair in `tokens.css`, which also holds the sidebar inks (`--nav-ink`, `--nav-active-ink`, `--focus-ring-on-navy`), the reference scale `--blue-50` to `--blue-950`, the gradients (`--grad-sidebar`, `--grad-primary`, `--grad-tile`, `--grad-rule`, `--grad-mark`, `--grad-hero`) and the shadows (`--shadow-card`, `--shadow-raised`, `--shadow-pop`, `--shadow-button`). Text pairs meet 4.5:1 and UI marks 3:1 in both themes.
- **Theme files**: `theme.css` restyles the shell and components (navy gradient sidebar, gradient primary buttons, card title bars, tiles, tables, pills, boards, notices); `theme-pages.css` holds the sign-in hero, the tablet bar, reduced motion, print and forced colours. Both load last, in that order.
- **Sidebar**: navy in light and dark. Anything inside it uses the sidebar inks; `--accent` text fails on navy.
- **Tables in a card body** run to the card's edges on screen, so the heading band is not inset.
- **Tablet portrait (560 to 791px)**: the sidebar is one compact navy bar (brand and Menu); Menu opens the links below it in columns. From 792px the sidebar sits beside the page.
- **Print**: gradients, shadows and the navy are removed; executive summary cards keep a grey edge.
- **Forced colours**: the current sidebar link and tab, a pressed switch button and an open report tile use the system highlight; pills and badges get a border; chart legend keys keep their series colours.
- **Cards and tiles never clip** (`overflow: hidden`), so a hover tip can open over their edge; `test/theme.test.ts` checks this and the 400-line limit.
